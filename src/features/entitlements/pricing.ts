export type PricingCurrency = "USD" | "NGN";
export type BillingInterval = "monthly" | "yearly";

export interface PricingTier {
  id: "free" | "pro" | "team_5" | "team_10";
  plan: "free" | "pro" | "team";
  name: string;
  tagline: string;
  seats: number;
  monthlyAllowance: string;
  badge?: string;
  prices: {
    USD: { monthly: number; yearly: number };
    NGN: { monthly: number; yearly: number };
  };
  highlights: string[];
}

export const PRICING_TIERS: readonly PricingTier[] = [
  {
    id: "free",
    plan: "free",
    name: "Free",
    tagline: "Core study & clean sanctuary projection",
    seats: 1,
    monthlyAllowance: "5 Ask Scripture searches / day",
    prices: {
      USD: { monthly: 0, yearly: 0 },
      NGN: { monthly: 0, yearly: 0 },
    },
    highlights: [
      "Watermark-free live output, NDI & LAN companion",
      "Offline Moonshine sermon listen + Strong's lexicons",
      "KJV, BSB & WEB built-in + 5 Ask Scripture searches / day",
    ],
  },
  {
    id: "pro",
    plan: "pro",
    name: "Pro",
    tagline: "For solo pastors & primary operators",
    seats: 1,
    monthlyAllowance: "500 Ask Scripture searches / month",
    badge: "Solo",
    prices: {
      USD: { monthly: 10, yearly: 100 },
      NGN: { monthly: 10_000, yearly: 100_000 },
    },
    highlights: [
      "500 Ask Scripture & sermon cloud lookups / month",
      "500 MB encrypted Cloud Sync & backups",
      "1 seat across your own devices",
    ],
  },
  {
    id: "team_5",
    plan: "team",
    name: "Team (5 seats)",
    tagline: "Shared search pool & library for worship teams",
    seats: 5,
    monthlyAllowance: "1,500 shared searches / month",
    badge: "Most popular",
    prices: {
      USD: { monthly: 25, yearly: 250 },
      NGN: { monthly: 30_000, yearly: 300_000 },
    },
    highlights: [
      "1,500 shared Ask Scripture searches / month across 5 seats",
      "Shared Songs, Service Plans & Live Verse Alerts",
      "500 MB Cloud Sync per member + team controls",
    ],
  },
  {
    id: "team_10",
    plan: "team",
    name: "Team (10 seats)",
    tagline: "Multi-campus & larger media teams",
    seats: 10,
    monthlyAllowance: "2,500 shared searches / month",
    prices: {
      USD: { monthly: 40, yearly: 400 },
      NGN: { monthly: 50_000, yearly: 500_000 },
    },
    highlights: [
      "2,500 shared Ask Scripture searches / month across 10 seats",
      "Full Shared Library & team verse sharing",
      "Volume savings per seat for multi-campus teams",
    ],
  },
];

export function formatTierPrice(
  tier: PricingTier,
  currency: PricingCurrency,
  interval: BillingInterval,
): string {
  const amount = tier.prices[currency][interval];
  if (amount <= 0) return "Free";
  const suffix = interval === "yearly" ? "/yr" : "/mo";
  return `${formatMoney(amount, currency)}${suffix}`;
}

export function formatMoney(amount: number, currency: PricingCurrency): string {
  if (currency === "NGN") {
    return `₦${amount.toLocaleString("en-NG")}`;
  }
  return `$${amount.toLocaleString("en-US")}`;
}

export function annualSavingsAmount(
  tier: PricingTier,
  currency: PricingCurrency,
): number {
  const { monthly, yearly } = tier.prices[currency];
  if (monthly <= 0 || yearly <= 0) return 0;
  return Math.max(0, monthly * 12 - yearly);
}

export function maxAnnualSavingsPercent(): number {
  let maxPct = 0;
  for (const tier of PRICING_TIERS) {
    for (const cur of ["USD", "NGN"] as const) {
      const { monthly, yearly } = tier.prices[cur];
      if (monthly > 0 && yearly > 0 && yearly < monthly * 12) {
        const pct = Math.round(((monthly * 12 - yearly) / (monthly * 12)) * 100);
        if (pct > maxPct) maxPct = pct;
      }
    }
  }
  return maxPct;
}

export function detectDefaultCurrency(): PricingCurrency {
  try {
    const opts = Intl.DateTimeFormat().resolvedOptions();
    if (opts.timeZone === "Africa/Lagos") return "NGN";
    if (typeof opts.locale === "string" && /-ng\b/i.test(opts.locale)) return "NGN";
  } catch {
    // Ignore when Intl is restricted
  }
  try {
    if (typeof navigator !== "undefined" && Array.isArray(navigator.languages)) {
      if (navigator.languages.some((lang) => /-ng\b/i.test(lang))) return "NGN";
    }
  } catch {
    // Ignore when navigator is restricted
  }
  return "USD";
}

export function teamMonthlyPoolForSeats(seats: number): number {
  const normalized = Math.max(1, Math.floor(seats));
  if (normalized <= 5) return 1500;
  if (normalized <= 10) return 2500;
  return 500 + 200 * normalized;
}
