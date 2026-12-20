import { getSupabase } from "../../lib/supabase.ts";

export interface OrgSummary {
  id: string;
  name: string;
  role: "owner" | "admin" | "member" | "viewer";
  status: "active" | "grace" | "suspended";
  plan: string;
  seat_limit: number;
  grace_until: string | null;
  auto_share_songs?: boolean;
  members: number;
}

export interface ActiveLicense {
  code: string;
  license_type: "team_free" | "team_single_seat" | "pro_free" | "custom";
  seats: number;
  valid_until: string | null;
  redeemed_at: string | null;
  org_id: string | null;
}

export interface Entitlements {
  plan: string;
  source: "personal" | "org";
  org_id: string | null;
  daily_searches: number;
  quota_period: "daily" | "monthly";
  search_limit: number;
  searches_used: number;
  search_remaining: number;
  pooled: boolean;
  pool_limit: number | null;
  features: Record<string, boolean>;
  sync_storage_mb: number;
  sync_used_bytes: number;
  active_license: ActiveLicense | null;
  orgs: OrgSummary[];
}

export const FREE_ENTITLEMENTS: Entitlements = {
  plan: "free",
  source: "personal",
  org_id: null,
  daily_searches: 5,
  quota_period: "daily",
  search_limit: 5,
  searches_used: 0,
  search_remaining: 5,
  pooled: false,
  pool_limit: null,
  features: {},
  sync_storage_mb: 0,
  sync_used_bytes: 0,
  active_license: null,
  orgs: [],
};

const LICENSE_CACHE_PREFIX = "yarda.activeLicense.";

function readCachedLicense(userId: string): ActiveLicense | null {
  try {
    if (typeof localStorage === "undefined") return null;
    const raw = localStorage.getItem(`${LICENSE_CACHE_PREFIX}${userId}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<ActiveLicense> | null;
    if (!parsed || typeof parsed.code !== "string" || !parsed.code) return null;
    if (parsed.valid_until && Date.parse(parsed.valid_until) <= Date.now()) return null;
    return {
      code: parsed.code,
      license_type: (parsed.license_type as ActiveLicense["license_type"]) ?? "pro_free",
      seats: Number(parsed.seats) || 1,
      valid_until: parsed.valid_until ?? null,
      redeemed_at: parsed.redeemed_at ?? null,
      org_id: parsed.org_id ?? null,
    };
  } catch {
    return null;
  }
}

function writeCachedLicense(userId: string, license: ActiveLicense | null): void {
  try {
    if (typeof localStorage === "undefined") return;
    if (!license) {
      localStorage.removeItem(`${LICENSE_CACHE_PREFIX}${userId}`);
    } else {
      localStorage.setItem(`${LICENSE_CACHE_PREFIX}${userId}`, JSON.stringify(license));
    }
  } catch {
    // Ignore storage errors
  }
}

/**
 * Fetches user entitlements via the `my_entitlements` Postgres RPC.
 * Falls back safely to FREE_ENTITLEMENTS if unauthenticated, offline, or build has no Supabase.
 */
export async function fetchEntitlements(): Promise<Entitlements> {
  const supabase = getSupabase();
  if (!supabase) return FREE_ENTITLEMENTS;

  try {
    const { data: sessionData } = await supabase.auth.getSession();
    if (!sessionData.session?.user) {
      return FREE_ENTITLEMENTS;
    }

    const { data, error } = await supabase.rpc("my_entitlements");
    if (error || !data || typeof data !== "object") {
      return FREE_ENTITLEMENTS;
    }

    const raw = data as any;
    const searchLimit = Number(raw.search_limit ?? raw.daily_searches) || 5;
    const searchesUsed = Number(raw.searches_used) || 0;
    const searchRemaining =
      raw.search_remaining != null
        ? Math.max(Number(raw.search_remaining) || 0, 0)
        : Math.max(searchLimit - searchesUsed, 0);
    const plan = String(raw.plan ?? "free");
    const serverLicense: ActiveLicense | null =
      raw.active_license && typeof raw.active_license === "object" && typeof raw.active_license.code === "string"
        ? {
            code: String(raw.active_license.code),
            license_type: raw.active_license.license_type ?? "pro_free",
            seats: Number(raw.active_license.seats) || 1,
            valid_until: raw.active_license.valid_until ? String(raw.active_license.valid_until) : null,
            redeemed_at: raw.active_license.redeemed_at ? String(raw.active_license.redeemed_at) : null,
            org_id: raw.active_license.org_id ? String(raw.active_license.org_id) : null,
          }
        : null;
    const uid = sessionData.session.user.id;
    const cachedLicense = plan !== "free" ? readCachedLicense(uid) : null;
    if (plan === "free") {
      writeCachedLicense(uid, null);
    } else if (serverLicense) {
      writeCachedLicense(uid, serverLicense);
    }
    const activeLicense =
      serverLicense ??
      (cachedLicense && (cachedLicense.org_id ?? null) === (raw.org_id ? String(raw.org_id) : null)
        ? cachedLicense
        : null);

    return {
      plan,
      source: raw.source === "org" ? "org" : "personal",
      org_id: raw.org_id ? String(raw.org_id) : null,
      daily_searches: Number(raw.daily_searches) || searchLimit,
      quota_period: raw.quota_period === "monthly" ? "monthly" : "daily",
      search_limit: searchLimit,
      searches_used: searchesUsed,
      search_remaining: searchRemaining,
      pooled: Boolean(raw.pooled),
      pool_limit: raw.pool_limit != null ? Number(raw.pool_limit) : null,
      features: raw.features && typeof raw.features === "object" ? raw.features : {},
      sync_storage_mb: Number(raw.sync_storage_mb) || 0,
      sync_used_bytes: Number(raw.sync_used_bytes) || 0,
      active_license: activeLicense,
      orgs: Array.isArray(raw.orgs) ? raw.orgs : [],
    };
  } catch {
    return FREE_ENTITLEMENTS;
  }
}

/**
 * Requests a hosted checkout session URL for purchasing or upgrading to Pro or Team.
 */
export async function createCheckout(params: {
  plan: "pro" | "team";
  org_id?: string;
  /** Team only: number of seats (1-1000). */
  seats?: number;
  /** Pro only: choose the monthly or yearly product when both are configured. */
  interval?: "monthly" | "yearly";
}): Promise<string> {
  const supabase = getSupabase();
  if (!supabase) throw new Error("Supabase is not configured.");

  const { data, error } = await supabase.functions.invoke("billing-checkout", {
    body: params,
  });

  if (error) {
    const ctx = (error as { context?: unknown }).context;
    if (ctx instanceof Response) {
      const body = await ctx.json().catch(() => null);
      if (body?.message) throw new Error(body.message);
    }
    throw new Error(error.message || "Failed to start checkout.");
  }

  const url = (data as { checkout_url?: string })?.checkout_url;
  if (!url) throw new Error("No checkout URL returned from server.");
  return url;
}

/**
 * Requests customer portal URL for changing payment method, invoices or cancelling.
 */
export async function createPortalSession(orgId?: string): Promise<string> {
  const supabase = getSupabase();
  if (!supabase) throw new Error("Supabase is not configured.");

  const { data, error } = await supabase.functions.invoke("billing-portal", {
    body: orgId ? { org_id: orgId } : {},
  });

  if (error) {
    const ctx = (error as { context?: unknown }).context;
    if (ctx instanceof Response) {
      const body = await ctx.json().catch(() => null);
      if (body?.message) throw new Error(body.message);
    }
    throw new Error(error.message || "Failed to open customer portal.");
  }

  const url = (data as { portal_url?: string })?.portal_url;
  if (!url) throw new Error("No portal URL returned from server.");
  return url;
}

export interface LicenseRedemptionResult {
  success: boolean;
  code: string;
  license_type: "team_free" | "team_single_seat" | "pro_free" | "custom";
  seats: number;
  org_id: string | null;
  valid_until: string | null;
  billing_mode: string;
}

const LICENSE_ERROR_MESSAGES: Array<[string, string]> = [
  ["not_authenticated", "Please sign in before activating a license key."],
  ["empty_code", "Enter a license key first."],
  ["invalid_license", "That license key wasn't found. Check the code and try again."],
  ["license_inactive", "This license key is no longer active."],
  ["license_expired", "This license key has expired."],
  ["license_already_redeemed", "This license key has already been redeemed."],
  ["forbidden_org_permission", "Only an organization owner or admin can activate a team license."],
];

const PILOT_BILLING_MESSAGE =
  "Online checkout opens in v1.0.0. During the pilot, activate a complimentary license key in Settings → Account.";

export function formatBillingError(err: unknown, fallback = "Couldn't open checkout."): string {
  const raw = err instanceof Error ? err.message : typeof err === "string" ? err : "";
  const lower = raw.toLowerCase();
  if (
    lower.includes("polar_access_token") ||
    lower.includes("not configured") ||
    lower.includes("no pro product is configured") ||
    lower.includes("no team product is configured") ||
    lower.includes("no_product_for_selection")
  ) {
    return PILOT_BILLING_MESSAGE;
  }
  return raw || fallback;
}

export function formatLicenseError(err: unknown): string {
  const raw = err instanceof Error ? err.message : typeof err === "string" ? err : "";
  const lower = raw.toLowerCase();
  for (const [token, message] of LICENSE_ERROR_MESSAGES) {
    if (lower.includes(token)) return message;
  }
  return raw || "Couldn't activate license key. Please try again.";
}

/**
 * Redeems a license key for the current user (or specified organization) via `redeem_license_key`.
 */
export async function redeemLicenseKey(
  code: string,
  orgId?: string | null,
): Promise<LicenseRedemptionResult> {
  const supabase = getSupabase();
  if (!supabase) throw new Error("Accounts aren't available in this build.");

  const trimmed = code.trim();
  if (!trimmed) throw new Error("Enter a license key first.");

  const { data: sessionData } = await supabase.auth.getSession();
  if (!sessionData.session?.user) {
    throw new Error("Please sign in before activating a license key.");
  }

  const { data, error } = await supabase.rpc("redeem_license_key", {
    p_code: trimmed,
    p_org_id: orgId ?? null,
  });

  if (error) {
    throw new Error(formatLicenseError(error.message));
  }

  if (!data || typeof data !== "object") {
    throw new Error("Unexpected response from license server.");
  }

  const result = data as LicenseRedemptionResult;
  writeCachedLicense(sessionData.session.user.id, {
    code: result.code,
    license_type: result.license_type,
    seats: result.seats,
    valid_until: result.valid_until,
    redeemed_at: new Date().toISOString(),
    org_id: result.org_id,
  });

  return result;
}
