import { useState } from "react";
import {
  detectDefaultCurrency,
  formatTierPrice,
  PRICING_TIERS,
  useEntitlementStore,
  type BillingInterval,
  type PricingCurrency,
  type PricingTier,
} from "../../features/entitlements";
import { useOrgStore } from "../../features/orgs/orgStore";

interface Props {
  signedIn: boolean;
  activePlan: string;
  onRequireSignIn: () => void;
  onError: (msg: string | null) => void;
}

export default function PlanComparisonSection({
  signedIn,
  activePlan,
  onRequireSignIn,
  onError,
}: Props) {
  const { entitlements, openCheckout, openPortal } = useEntitlementStore();
  const [currency, setCurrency] = useState<PricingCurrency>(() => detectDefaultCurrency());
  const [interval, setInterval] = useState<BillingInterval>("monthly");
  const [busyTier, setBusyTier] = useState<string | null>(null);
  const [pendingTeamTier, setPendingTeamTier] = useState<PricingTier | null>(null);
  const [newOrgName, setNewOrgName] = useState("");

  const ownerOrg = entitlements.orgs.find((o) => o.role === "owner") ?? null;

  async function startTierCheckout(tier: PricingTier) {
    if (tier.plan === "free") return;
    if (!signedIn) {
      onRequireSignIn();
      return;
    }

    onError(null);

    if (tier.plan === "pro") {
      setBusyTier(tier.id);
      try {
        await openCheckout("pro", undefined, 1, interval);
      } catch (e) {
        onError(e instanceof Error ? e.message : "Couldn't open checkout.");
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
        onError(e instanceof Error ? e.message : "Couldn't open team checkout.");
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
      onError("Enter a church or team name (at least 2 characters).");
      return;
    }

    setBusyTier(pendingTeamTier.id);
    onError(null);
    try {
      const orgId = await useOrgStore.getState().createOrg(trimmed);
      const tier = pendingTeamTier;
      setPendingTeamTier(null);
      setNewOrgName("");
      await openCheckout("team", orgId, tier.seats, interval);
    } catch (err) {
      onError(err instanceof Error ? err.message : "Couldn't create team for checkout.");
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

  return (
    <div className="px-8 py-5 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <p className="set-title">Plans &amp; Pricing</p>
          <p className="set-desc">
            Presentation stays watermark-free on Free. Upgrade for monthly Ask Scripture search pools, Cloud Sync &amp; Team sharing.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex rounded-lg border border-outline-variant bg-surface-container-low p-0.5 text-[12px] font-body-ui">
            {(["monthly", "yearly"] as const).map((opt) => (
              <button
                key={opt}
                type="button"
                onClick={() => setInterval(opt)}
                className={`px-2.5 py-1 rounded-md font-medium transition-colors ${
                  interval === opt
                    ? "bg-primary text-on-primary"
                    : "text-on-surface-variant hover:text-on-surface"
                }`}
              >
                {opt === "yearly" ? "Yearly · 2 mos free" : "Monthly"}
              </button>
            ))}
          </div>

          <div className="inline-flex rounded-lg border border-outline-variant bg-surface-container-low p-0.5 text-[12px] font-body-ui">
            {(["USD", "NGN"] as const).map((cur) => (
              <button
                key={cur}
                type="button"
                onClick={() => setCurrency(cur)}
                className={`px-2.5 py-1 rounded-md font-medium transition-colors ${
                  currency === cur
                    ? "bg-primary text-on-primary"
                    : "text-on-surface-variant hover:text-on-surface"
                }`}
              >
                {cur === "USD" ? "$ USD" : "₦ NGN"}
              </button>
            ))}
          </div>
        </div>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
        {PRICING_TIERS.map((tier) => {
          const current = isCurrentTier(tier);
          const highlighted = tier.id === "team_5";
          const isBusy = busyTier === tier.id;
          return (
            <div
              key={tier.id}
              className={`rounded-xl border p-4 flex flex-col justify-between gap-3 ${
                highlighted
                  ? "border-primary/45 bg-primary/5"
                  : "border-outline-variant bg-surface-container-low/40"
              }`}
            >
              <div className="space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-body-ui text-[13px] font-bold text-on-surface">{tier.name}</span>
                  {tier.badge && (
                    <span className="rounded-full bg-primary/15 text-primary px-2 py-0.5 text-[10px] font-bold font-body-ui uppercase tracking-wide">
                      {tier.badge}
                    </span>
                  )}
                </div>

                <div>
                  <div className="font-body-ui text-[20px] font-bold text-on-surface leading-tight">
                    {formatTierPrice(tier, currency, interval)}
                  </div>
                  <p className="font-body-ui text-[11px] text-on-surface-variant mt-0.5">{tier.tagline}</p>
                </div>

                <ul className="space-y-1.5 pt-1 text-[11px] font-body-ui text-on-surface-variant">
                  {tier.highlights.map((item) => (
                    <li key={item} className="flex items-start gap-1.5">
                      <span className="material-symbols-outlined text-[14px] text-primary shrink-0 mt-0.5">
                        check
                      </span>
                      <span>{item}</span>
                    </li>
                  ))}
                </ul>
              </div>

              {tier.plan === "free" ? (
                <span className="inline-flex justify-center rounded-lg border border-outline-variant px-3 py-1.5 font-body-ui text-[12px] font-medium text-on-surface-variant">
                  {current ? "Current plan" : "Always free"}
                </span>
              ) : current ? (
                <button
                  type="button"
                  onClick={() =>
                    openPortal(
                      entitlements.source === "org" && entitlements.org_id
                        ? entitlements.org_id
                        : undefined,
                    )
                  }
                  className="ctl rounded-lg px-3 py-1.5 font-body-ui text-[12px] font-medium w-full"
                >
                  Current · Manage
                </button>
              ) : (
                <button
                  type="button"
                  disabled={isBusy}
                  onClick={() => startTierCheckout(tier)}
                  className={`rounded-lg px-3 py-1.5 font-body-ui text-[12px] font-bold w-full disabled:opacity-40 ${
                    highlighted ? "btn-primary" : "ctl hover:border-primary/50"
                  }`}
                >
                  {isBusy
                    ? "Opening…"
                    : signedIn
                      ? `Choose ${tier.name}`
                      : `Sign in to choose`}
                </button>
              )}
            </div>
          );
        })}
      </div>

      {pendingTeamTier && (
        <form
          onSubmit={handleCreateOrgAndCheckout}
          className="rounded-xl border border-primary/30 bg-primary/5 p-3.5 flex flex-wrap items-center gap-2"
        >
          <span className="font-body-ui text-[12px] font-medium text-on-surface">
            Name your church or media team for {pendingTeamTier.name}:
          </span>
          <input
            type="text"
            value={newOrgName}
            onChange={(e) => setNewOrgName(e.target.value)}
            placeholder="e.g. Grace Chapel Media"
            className="field rounded-lg px-2.5 py-1.5 font-body-ui text-[12px] text-on-surface flex-1 min-w-[180px]"
            autoFocus
          />
          <button
            type="submit"
            disabled={busyTier === pendingTeamTier.id}
            className="btn-primary rounded-lg px-3 py-1.5 font-body-ui text-[12px] font-bold"
          >
            {busyTier === pendingTeamTier.id ? "Creating…" : "Continue to checkout"}
          </button>
          <button
            type="button"
            onClick={() => setPendingTeamTier(null)}
            className="ghost rounded-lg px-2.5 py-1.5 font-body-ui text-[12px] text-on-surface-variant"
          >
            Cancel
          </button>
        </form>
      )}
    </div>
  );
}
