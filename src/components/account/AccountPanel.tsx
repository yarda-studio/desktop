import { useEffect, useState, type ReactNode } from "react";
import { useAccountStore } from "../../store/accountStore";
import { redeemLicenseKey, useEntitlementStore } from "../../features/entitlements";
import { OrgSwitcher, OrgSettingsPanel } from "../../features/orgs";
import { useOrgStore } from "../../features/orgs/orgStore";
import { SyncStatusPill, BackupsPanel } from "../../features/sync";
import { SharedLibraryPanel } from "../../features/sharedLibrary";
import ErrorBoundary from "../ErrorBoundary";
import AccountDetails from "./AccountDetails";
import { planName } from "./planName";

/** Shared license key redemption form used for Free accounts and optional key replacement on paid accounts. */
function LicenseKeyForm({
  value,
  onChange,
  onSubmit,
  activating,
  className = "",
}: {
  value: string;
  onChange: (next: string) => void;
  onSubmit: (e: React.FormEvent) => void;
  activating: boolean;
  className?: string;
}) {
  return (
    <form onSubmit={onSubmit} className={`flex flex-wrap items-center gap-2.5 ${className}`}>
      <input
        type="text"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder="XXXX - XXXX - XXXX - XXXX"
        aria-label="License key"
        autoCapitalize="characters"
        spellCheck={false}
        className="field flex-1 min-w-[220px] rounded-xl px-4 py-2.5 font-metadata-mono text-[13px] tracking-wider uppercase text-on-surface placeholder:text-on-surface-variant/60 outline-none"
      />
      <button
        type="submit"
        disabled={activating || !value.trim()}
        className="btn-primary rounded-xl px-4 py-2.5 font-body-ui text-[13px] font-bold shrink-0 disabled:opacity-40"
      >
        {activating ? "Activating…" : "Activate license"}
      </button>
    </form>
  );
}

/** One line on the Account page: a title and description on the left, the value or action on the right. */
function Row({ title, description, children }: { title: string; description?: string; children?: ReactNode }) {
  return (
    <div className="set-row">
      <div className="min-w-0 flex-1 basis-64">
        <p className="set-title">{title}</p>
        {description && <p className="set-desc">{description}</p>}
      </div>
      {children}
    </div>
  );
}

function AccountPanelContent() {
  const { status, email, summary, refreshSummary, openModal } = useAccountStore();
  const { entitlements, refresh: refreshEntitlements, openPricing, openPortal } = useEntitlementStore();
  const currentOrgId = useOrgStore((s) => s.currentOrgId);
  const setOrgSettingsOpen = useOrgStore((s) => s.setSettingsOpen);
  const signedIn = status === "signedIn";

  const [openingPortal, setOpeningPortal] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [licenseInput, setLicenseInput] = useState("");
  const [activatingLicense, setActivatingLicense] = useState(false);
  const [licenseStatus, setLicenseStatus] = useState<{ kind: "success" | "error"; message: string } | null>(null);
  const [showKeyEntry, setShowKeyEntry] = useState(false);
  const [copiedKey, setCopiedKey] = useState(false);

  useEffect(() => {
    if (signedIn) {
      refreshSummary();
      refreshEntitlements();
    }
  }, [signedIn, refreshSummary, refreshEntitlements]);

  const activePlan = entitlements.plan || summary?.plan || "free";
  const isPaid = activePlan !== "free";
  const sourceOrg = entitlements.orgs.find((o) => o.id === entitlements.org_id);
  const planSourceText = entitlements.source === "org" && sourceOrg
    ? `Via ${sourceOrg.name}`
    : isPaid
      ? "Personal subscription"
      : "Personal free account";

  const limit = summary?.dailyLimit ?? entitlements.search_limit ?? entitlements.daily_searches;
  const used = summary?.usedToday ?? entitlements.searches_used ?? 0;
  const quotaPeriod = summary?.quotaPeriod ?? entitlements.quota_period ?? "daily";
  const remaining = Math.max(0, limit - used);

  const syncMbUsed = (entitlements.sync_used_bytes / (1024 * 1024)).toFixed(1);
  const syncStorageDesc = entitlements.sync_storage_mb > 0
    ? `${syncMbUsed} MB of ${entitlements.sync_storage_mb} MB used`
    : "Not included on Free plan";

  const ownerOrg = entitlements.orgs.find((o) => o.role === "owner") ?? null;
  const activeLicense = entitlements.active_license;

  async function handleCopyKey(code: string) {
    try {
      await navigator.clipboard.writeText(code);
      setCopiedKey(true);
      window.setTimeout(() => setCopiedKey(false), 1800);
    } catch {
      // Clipboard unavailable
    }
  }

  async function handleActivateLicense(e: React.FormEvent) {
    e.preventDefault();
    const code = licenseInput.trim();
    if (!code) {
      setLicenseStatus({ kind: "error", message: "Enter a license key first." });
      return;
    }
    if (!signedIn) {
      setLicenseStatus({ kind: "error", message: "Sign in first to activate your license key." });
      openModal();
      return;
    }

    setActivatingLicense(true);
    setLicenseStatus(null);
    setActionError(null);
    try {
      const result = await redeemLicenseKey(code, ownerOrg?.id ?? null);
      setLicenseInput("");
      setShowKeyEntry(false);
      await Promise.all([refreshEntitlements(), refreshSummary()]);
      if (result.org_id) {
        useOrgStore.getState().setCurrentOrgId(result.org_id);
        await useOrgStore.getState().refreshOrg();
      }
      const activatedLabel =
        result.license_type === "pro_free"
          ? "Yarda Pro"
          : `Yarda Team (${result.seats} ${result.seats === 1 ? "seat" : "seats"})`;
      setLicenseStatus({
        kind: "success",
        message: `License activated — ${activatedLabel} is now active.`,
      });
    } catch (err) {
      setLicenseStatus({
        kind: "error",
        message: err instanceof Error ? err.message : "Couldn't activate license key.",
      });
    } finally {
      setActivatingLicense(false);
    }
  }

  async function handleManageBilling() {
    setOpeningPortal(true);
    setActionError(null);
    try {
      await openPortal(entitlements.source === "org" && entitlements.org_id ? entitlements.org_id : undefined);
    } catch (e) {
      setActionError(e instanceof Error ? e.message : "Couldn't open billing portal.");
    } finally {
      setOpeningPortal(false);
    }
  }

  return (
    <div className="divide-y divide-outline-variant">
      {signedIn ? (
        <>
          <Row title="Account" description={email ?? undefined} />
          <div className="px-8 py-4">
            <AccountDetails hideEmail />
          </div>
        </>
      ) : (
        <Row title="Account" description="Sign in to connect to your church or sync across devices. New accounts are created automatically.">
          <div className="flex items-center gap-2">
            <button onClick={openModal} className="ghost rounded-lg px-3 py-2 font-body-ui text-[13px] font-semibold text-on-surface">Sign up</button>
            <button onClick={openModal} className="btn-primary rounded-lg px-4 py-2 font-body-ui text-[13px] font-bold">Sign in</button>
          </div>
        </Row>
      )}

      <Row title="Current plan" description={signedIn ? planSourceText : "Your active subscription plan"}>
        <div className="flex items-center gap-2.5">
          <span className="font-body-ui text-[13px] font-semibold text-on-surface">
            {planName(activePlan)}
          </span>
          {isPaid && (
            <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 px-2 py-0.5 font-body-ui text-[11px] font-semibold">
              Active
            </span>
          )}
          {isPaid && signedIn ? (
            <button
              onClick={handleManageBilling}
              disabled={openingPortal}
              className="ctl rounded-lg px-3 py-1 font-body-ui text-[12px] font-medium"
            >
              {openingPortal ? "Opening…" : "Manage billing"}
            </button>
          ) : (
            <button
              onClick={openPricing}
              className="btn-primary rounded-lg px-3.5 py-1 font-body-ui text-[12px] font-bold"
            >
              Upgrade
            </button>
          )}
        </div>
      </Row>

      <div className="px-8 py-5 space-y-3">
        {isPaid && signedIn ? (
          <>
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div>
                <p className="set-title">{activeLicense ? "License key" : "Active subscription"}</p>
                <p className="set-desc">
                  {activeLicense
                    ? `Active on ${planName(activePlan)}${
                        activeLicense.valid_until
                          ? ` · Valid until ${new Date(activeLicense.valid_until).toLocaleDateString()}`
                          : ""
                      }`
                    : `Your ${planName(activePlan)} plan is active (${planSourceText.toLowerCase()}).`}
                </p>
              </div>
              <button
                type="button"
                onClick={() => {
                  setShowKeyEntry((prev) => !prev);
                  setLicenseStatus(null);
                }}
                className="ghost rounded-lg px-2.5 py-1 font-body-ui text-[12px] font-medium text-on-surface-variant hover:text-on-surface"
              >
                {showKeyEntry ? "Cancel" : activeLicense ? "Use another key" : "Redeem a key"}
              </button>
            </div>

            {activeLicense ? (
              <div className="flex flex-wrap items-center justify-between gap-2.5 rounded-xl border border-outline-variant bg-surface-container-low/60 px-4 py-2.5">
                <div className="flex items-center gap-2.5 min-w-0">
                  <span className="inline-flex items-center rounded-full bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 px-2 py-0.5 font-body-ui text-[11px] font-semibold shrink-0">
                    Active
                  </span>
                  <code className="font-metadata-mono text-[13px] font-semibold tracking-wider text-on-surface truncate">
                    {activeLicense.code}
                  </code>
                </div>
                <button
                  type="button"
                  onClick={() => handleCopyKey(activeLicense.code)}
                  className="ctl rounded-lg px-2.5 py-1 font-body-ui text-[12px] font-medium shrink-0 inline-flex items-center gap-1"
                >
                  <span className="material-symbols-outlined text-[14px]" aria-hidden="true">
                    {copiedKey ? "check" : "content_copy"}
                  </span>
                  {copiedKey ? "Copied" : "Copy"}
                </button>
              </div>
            ) : (
              <div className="flex flex-wrap items-center justify-between gap-2.5 rounded-xl border border-outline-variant bg-surface-container-low/60 px-4 py-2.5">
                <div className="flex items-center gap-2.5 min-w-0">
                  <span className="inline-flex items-center rounded-full bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 px-2 py-0.5 font-body-ui text-[11px] font-semibold shrink-0">
                    Active
                  </span>
                  <span className="font-body-ui text-[13px] font-semibold text-on-surface">
                    {planName(activePlan)}
                  </span>
                  <span className="font-body-ui text-[12px] text-on-surface-variant">
                    · {planSourceText}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={openPricing}
                  className="ctl rounded-lg px-2.5 py-1 font-body-ui text-[12px] font-medium shrink-0"
                >
                  View plans
                </button>
              </div>
            )}

            {showKeyEntry && (
              <LicenseKeyForm
                value={licenseInput}
                onChange={(val) => {
                  setLicenseInput(val);
                  if (licenseStatus) setLicenseStatus(null);
                }}
                onSubmit={handleActivateLicense}
                activating={activatingLicense}
                className="pt-1"
              />
            )}

            {licenseStatus && (
              <p
                role={licenseStatus.kind === "error" ? "alert" : "status"}
                className={`font-body-ui text-[12px] font-medium ${
                  licenseStatus.kind === "error" ? "text-error" : "text-emerald-500"
                }`}
              >
                {licenseStatus.message}
              </p>
            )}
          </>
        ) : (
          <>
            <div>
              <p className="set-title">License key</p>
              <p className="set-desc">Enter license key to unlock all features</p>
            </div>

            <LicenseKeyForm
              value={licenseInput}
              onChange={(val) => {
                setLicenseInput(val);
                if (licenseStatus) setLicenseStatus(null);
              }}
              onSubmit={handleActivateLicense}
              activating={activatingLicense}
            />

            {licenseStatus && (
              <p
                role={licenseStatus.kind === "error" ? "alert" : "status"}
                className={`font-body-ui text-[12px] font-medium ${
                  licenseStatus.kind === "error" ? "text-error" : "text-emerald-500"
                }`}
              >
                {licenseStatus.message}
              </p>
            )}

            <p className="font-body-ui text-[13px] text-on-surface-variant">
              Don&apos;t have a license key?{" "}
              <button
                type="button"
                onClick={openPricing}
                className="text-primary underline underline-offset-2 font-medium hover:opacity-85 transition-opacity"
              >
                Get a license key
              </button>
            </p>
          </>
        )}
      </div>

      <Row
        title="Ask Scripture usage"
        description={
          quotaPeriod === "monthly"
            ? "Monthly Ask Scripture searches (resets on the 1st UTC)."
            : "Searches used today (resets at midnight UTC)."
        }
      >
        <span className="font-body-ui text-[13px] font-semibold text-on-surface">
          {!signedIn
            ? "Sign in to see"
            : limit !== null
              ? `${remaining} of ${limit} searches left ${quotaPeriod === "monthly" ? "this month" : "today"}${entitlements.pooled ? " (team pool)" : ""}`
              : `${used} searches used ${quotaPeriod === "monthly" ? "this month" : "today"}`}
        </span>
      </Row>

      <Row title="Cloud sync storage" description="Cloud backup and sync for notes, bookmarks, and settings.">
        <div className="flex items-center gap-3">
          <span className="font-body-ui text-[13px] font-semibold text-on-surface">
            {!signedIn ? "Sign in to see" : syncStorageDesc}
          </span>
          {signedIn && <SyncStatusPill />}
          {signedIn && entitlements.sync_storage_mb === 0 && (
            <button
              onClick={openPricing}
              className="ghost text-primary rounded-md px-2 py-0.5 font-body-ui text-[12px] font-semibold hover:underline"
            >
              Get Sync
            </button>
          )}
        </div>
      </Row>

      {signedIn && entitlements.sync_storage_mb > 0 && (
        <div className="px-8 py-3">
          <BackupsPanel />
        </div>
      )}

      {signedIn && (
        <Row title="Teams & Organizations" description="Manage your worship teams, members, and shared library.">
          <div className="flex items-center gap-2">
            <OrgSwitcher />
            {entitlements.orgs.length > 0 && currentOrgId && (
              <button
                type="button"
                onClick={() => setOrgSettingsOpen(true)}
                className="ctl rounded-lg px-3 py-1 font-body-ui text-[12px] font-medium inline-flex items-center gap-1.5"
              >
                <span className="material-symbols-outlined !text-[15px]" aria-hidden="true">settings</span>
                Team settings
              </button>
            )}
          </div>
        </Row>
      )}

      {actionError && (
        <div className="px-8 py-2 bg-error/10 border-y border-error/20 text-error font-body-ui text-[12px]">
          {actionError}
        </div>
      )}

      <OrgSettingsPanel />

      {signedIn && (
        <div className="px-8 pb-6">
          <SharedLibraryPanel />
        </div>
      )}
    </div>
  );
}

/** Settings → Account: sign in or out, the current plan, usage today, and sync storage. */
export default function AccountPanel() {
  return (
    <ErrorBoundary>
      <AccountPanelContent />
    </ErrorBoundary>
  );
}
