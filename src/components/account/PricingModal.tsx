import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useDialogA11y } from "../../hooks/useDialogA11y";
import { useAccountStore } from "../../store/accountStore";
import {
  annualSavingsAmount,
  detectDefaultCurrency,
  formatBillingError,
  formatMoney,
  maxAnnualSavingsPercent,
  PRICING_TIERS,
  useEntitlementStore,
  type BillingInterval,
  type PricingTier,
} from "../../features/entitlements";
import { useOrgStore } from "../../features/orgs/orgStore";

const TIER_INTRO: Record<PricingTier["id"], string> = {
  free: "Included for free:",
  pro: "Everything in Free, with:",
  team_5: "Everything in Pro, with:",
  team_10: "Everything in Team (5 seats), with:",
};

export default function PricingModal() {
  const { status, openModal: openAuthModal } = useAccountStore();
  const {
    pricingOpen,
    closePricing,
    entitlements,
    plan: activePlan,
    openCheckout,
    openPortal,
  } = useEntitlementStore();

  const signedIn = status === "signedIn";
  const currency = detectDefaultCurrency();
  const [interval, setInterval] = useState<BillingInterval>("yearly");
  const [busyTier, setBusyTier] = useState<string | null>(null);
  const [pendingTeamTier, setPendingTeamTier] = useState<PricingTier | null>(null);
  const [pendingAuthTier, setPendingAuthTier] = useState<PricingTier | null>(null);
  const [newOrgName, setNewOrgName] = useState("");
  const [error, setError] = useState<string | null>(null);

  const dialogRef = useRef<HTMLDivElement>(null);
  useDialogA11y(dialogRef, pricingOpen, closePricing);

  const ownerOrg = entitlements.orgs.find((o) => o.role === "owner") ?? null;
  const savingsPct = maxAnnualSavingsPercent();

  useEffect(() => {
    if (!pricingOpen) {
      setError(null);
      setPendingTeamTier(null);
      setPendingAuthTier(null);
      setNewOrgName("");
    }
  }, [pricingOpen]);

  // If the user clicked a tier while signed out and just completed sign-in, continue automatically.
  useEffect(() => {
    if (!pricingOpen || !signedIn || !pendingAuthTier) return;
    const tier = pendingAuthTier;
    setPendingAuthTier(null);
    void startTierCheckout(tier);
  }, [pricingOpen, signedIn, pendingAuthTier]);

  if (!pricingOpen) return null;

  async function startTierCheckout(tier: PricingTier) {
    if (tier.plan === "free") return;
    if (!signedIn) {
      setPendingAuthTier(tier);
      setError("Sign in first to continue to checkout.");
      openAuthModal();
      return;
    }

    setError(null);

    if (tier.plan === "pro") {
      setBusyTier(tier.id);
      try {
        await openCheckout("pro", undefined, 1, interval);
      } catch (e) {
        setError(formatBillingError(e, "Couldn't open checkout."));
      } finally {
        setBusyTier(null);
      }
      return;
    }

    if (ownerOrg) {
      setBusyTier(tier.id);
      try {
        await openCheckout("team", ownerOrg.id, tier.seats, interval);
      } catch (e) {
        setError(formatBillingError(e, "Couldn't open team checkout."));
      } finally {
        setBusyTier(null);
      }
      return;
    }

    setPendingTeamTier(tier);
  }

  async function handleCreateOrgAndCheckout(e: React.FormEvent) {
    e.preventDefault();
    if (!pendingTeamTier) return;
    const trimmed = newOrgName.trim();
    if (trimmed.length < 2) {
      setError("Enter a church or team name (at least 2 characters).");
      return;
    }

    setBusyTier(pendingTeamTier.id);
    setError(null);
    try {
      const orgId = await useOrgStore.getState().createOrg(trimmed);
      const tier = pendingTeamTier;
      setPendingTeamTier(null);
      setNewOrgName("");
      await openCheckout("team", orgId, tier.seats, interval);
    } catch (err) {
      setError(formatBillingError(err, "Couldn't create team for checkout."));
    } finally {
      setBusyTier(null);
    }
  }

  async function handleManageBilling() {
    setError(null);
    setBusyTier("manage");
    try {
      await openPortal(
        entitlements.source === "org" && entitlements.org_id ? entitlements.org_id : undefined,
      );
    } catch (e) {
      setError(formatBillingError(e, "Couldn't open billing portal."));
    } finally {
      setBusyTier(null);
    }
  }

  function isCurrentTier(tier: PricingTier): boolean {
    if (tier.plan === "free") return activePlan === "free";
    if (tier.plan === "pro") return activePlan === "pro";
    if (activePlan !== "team" || !ownerOrg) return false;
    return tier.seats === 10 ? ownerOrg.seat_limit >= 10 : ownerOrg.seat_limit < 10;
  }

  return createPortal(
    <div
      className="fixed inset-0 z-[65] flex items-center justify-center bg-black/60 backdrop-blur-sm p-2 sm:p-6"
      onClick={closePricing}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="pricing-modal-title"
        className="w-full max-w-[1140px] max-h-[92vh] rounded-3xl glass glass-strong overflow-hidden flex flex-col shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-end px-5 pt-4 pb-1 shrink-0">
          <button
            type="button"
            onClick={closePricing}
            className="ctl rounded-lg p-1.5 text-secondary hover:text-on-surface"
            aria-label="Close pricing"
          >
            <span className="material-symbols-outlined text-[20px]" aria-hidden="true">close</span>
          </button>
        </div>

        <div className="flex-1 min-h-0 overflow-y-auto px-5 sm:px-8 pb-6 space-y-6">
          {/* Header */}
          <div className="text-center space-y-2 max-w-xl mx-auto">
            <h2
              id="pricing-modal-title"
              className="font-headline-sm text-[26px] sm:text-[32px] font-bold text-on-surface tracking-tight"
            >
              Choose your plan
            </h2>
            <p className="font-body-ui text-[14px] text-on-surface-variant leading-relaxed">
              Unlock monthly Ask Scripture search pools, encrypted Cloud Sync, and team collaboration.
            </p>
          </div>

          {/* Billing interval control */}
          <div className="flex items-center justify-center">
            <div className="inline-flex rounded-full border border-outline-variant bg-surface-container-low p-1 text-[13px] font-body-ui">
              <button
                type="button"
                onClick={() => setInterval("monthly")}
                className={`px-4 py-1.5 rounded-full font-medium transition-colors ${
                  interval === "monthly"
                    ? "bg-primary text-on-primary font-semibold"
                    : "text-on-surface-variant hover:text-on-surface"
                }`}
              >
                Monthly
              </button>
              <button
                type="button"
                onClick={() => setInterval("yearly")}
                className={`px-4 py-1.5 rounded-full font-medium transition-colors ${
                  interval === "yearly"
                    ? "bg-primary text-on-primary font-semibold"
                    : "text-on-surface-variant hover:text-on-surface"
                }`}
              >
                Yearly{savingsPct > 0 ? ` · Save ${savingsPct}%` : ""}
              </button>
            </div>
          </div>

          {error && (
            <div
              role="alert"
              className="max-w-2xl mx-auto px-4 py-2.5 rounded-xl bg-error/10 border border-error/25 text-error font-body-ui text-[13px] text-center"
            >
              {error}
            </div>
          )}

          {/* Plan cards */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 items-stretch">
            {PRICING_TIERS.map((tier) => {
              const current = isCurrentTier(tier);
              const highlighted = tier.id === "team_5";
              const isBusy = busyTier === tier.id;
              const price = tier.prices[currency][interval];
              const savings = annualSavingsAmount(tier, currency);

              return (
                <div
                  key={tier.id}
                  className={`rounded-2xl border p-5 flex flex-col ${
                    highlighted
                      ? "border-primary/45 bg-primary/[0.06]"
                      : "border-outline-variant bg-surface-container-low/50"
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <h3 className="font-body-ui text-[17px] font-bold text-on-surface leading-snug">
                      {tier.name}
                    </h3>
                    {tier.badge && (
                      <span className="rounded-full bg-primary/15 text-primary px-2.5 py-0.5 text-[10px] font-bold font-body-ui uppercase tracking-wide shrink-0">
                        {tier.badge}
                      </span>
                    )}
                  </div>
                  <p className="font-body-ui text-[12px] text-on-surface-variant mt-1 min-h-[34px]">
                    {tier.tagline}
                  </p>

                  {/* Price */}
                  <div className="mt-4 mb-5 flex items-baseline gap-2.5 flex-wrap">
                    <span className="font-body-ui text-[30px] font-bold tracking-tight text-on-surface leading-none tabular-nums">
                      {formatMoney(price, currency)}
                    </span>
                    {tier.plan === "free" ? (
                      <span className="font-body-ui text-[12px] text-on-surface-variant">
                        5 searches / day, anytime
                      </span>
                    ) : interval === "yearly" ? (
                      <div className="font-body-ui text-[11px] leading-tight">
                        <p className="text-on-surface-variant">Per year, billed annually</p>
                        {savings > 0 && (
                          <p className="text-emerald-500 font-semibold mt-0.5">
                            Save {formatMoney(savings, currency)} a year
                          </p>
                        )}
                      </div>
                    ) : (
                      <span className="font-body-ui text-[12px] text-on-surface-variant">
                        Per month
                      </span>
                    )}
                  </div>

                  {/* CTA */}
                  {tier.plan === "free" ? (
                    <button
                      type="button"
                      disabled
                      className="w-full rounded-xl border border-outline-variant bg-surface-container/50 px-4 py-2.5 font-body-ui text-[13px] font-semibold text-on-surface-variant cursor-default"
                    >
                      {current ? "Your current plan" : "Always free"}
                    </button>
                  ) : current ? (
                    <button
                      type="button"
                      disabled={busyTier === "manage"}
                      onClick={handleManageBilling}
                      className="ctl w-full rounded-xl px-4 py-2.5 font-body-ui text-[13px] font-semibold disabled:opacity-40"
                    >
                      {busyTier === "manage" ? "Opening…" : "Current · Manage billing"}
                    </button>
                  ) : (
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => startTierCheckout(tier)}
                      className={`w-full rounded-xl px-4 py-2.5 font-body-ui text-[13px] font-bold disabled:opacity-40 ${
                        highlighted
                          ? "btn-primary"
                          : "ctl hover:border-primary/50 text-on-surface"
                      }`}
                    >
                      {isBusy ? "Opening checkout…" : `Upgrade to ${tier.name}`}
                    </button>
                  )}

                  <div className="border-t border-outline-variant my-5" />

                  {/* Highlights */}
                  <div className="space-y-2.5 flex-1">
                    <p className="font-body-ui text-[12px] font-semibold text-on-surface">
                      {TIER_INTRO[tier.id]}
                    </p>
                    <ul className="space-y-2 text-[12px] font-body-ui text-on-surface-variant">
                      {tier.highlights.map((item) => (
                        <li key={item} className="flex items-start gap-2">
                          <span
                            className="material-symbols-outlined text-[16px] text-primary shrink-0 mt-0.5"
                            aria-hidden="true"
                          >
                            check
                          </span>
                          <span>{item}</span>
                        </li>
                      ))}
                    </ul>
                  </div>
                </div>
              );
            })}
          </div>

          {pendingTeamTier && (
            <form
              onSubmit={handleCreateOrgAndCheckout}
              className="max-w-2xl mx-auto rounded-2xl border border-primary/35 bg-primary/[0.06] p-4 flex flex-wrap items-center gap-3"
            >
              <span className="font-body-ui text-[13px] font-medium text-on-surface">
                Name your church or media team for {pendingTeamTier.name}:
              </span>
              <input
                type="text"
                value={newOrgName}
                onChange={(e) => setNewOrgName(e.target.value)}
                placeholder="e.g. Grace Chapel Media"
                className="field rounded-xl px-3 py-2 font-body-ui text-[13px] text-on-surface flex-1 min-w-[180px]"
                autoFocus
              />
              <button
                type="submit"
                disabled={busyTier === pendingTeamTier.id}
                className="btn-primary rounded-xl px-4 py-2 font-body-ui text-[13px] font-bold"
              >
                {busyTier === pendingTeamTier.id ? "Creating…" : "Continue to checkout"}
              </button>
              <button
                type="button"
                onClick={() => setPendingTeamTier(null)}
                className="ghost rounded-xl px-3 py-2 font-body-ui text-[13px] text-on-surface-variant"
              >
                Cancel
              </button>
            </form>
          )}

          <p className="text-center font-body-ui text-[12px] text-on-surface-variant pt-1">
            Have a pilot license key? Activate it in{" "}
            <button
              type="button"
              onClick={closePricing}
              className="text-primary underline underline-offset-2 font-medium hover:opacity-85"
            >
              Settings → Account
            </button>
            . Paid checkout opens in v1.0.0.
          </p>
        </div>
      </div>
    </div>,
    document.body,
  );
}
