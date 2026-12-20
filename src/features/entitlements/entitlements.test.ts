import { test, describe } from "node:test";
import * as assert from "node:assert/strict";
import { planName } from "../../components/account/planName.ts";
import { useEntitlementStore } from "./entitlementStore.ts";
import { formatBillingError, formatLicenseError, FREE_ENTITLEMENTS } from "./api.ts";
import {
  annualSavingsAmount,
  formatTierPrice,
  maxAnnualSavingsPercent,
  PRICING_TIERS,
  teamMonthlyPoolForSeats,
} from "./pricing.ts";

describe("Entitlements feature unit tests", () => {
  test("planName formats plans properly", () => {
    assert.equal(planName("free"), "Yarda Free");
    assert.equal(planName("pro"), "Yarda Pro");
    assert.equal(planName("team"), "Yarda Team");
    assert.equal(planName(null), "Yarda Free");
    assert.equal(planName(undefined), "Yarda Free");
    assert.equal(planName("custom"), "Yarda Custom");
  });

  test("FREE_ENTITLEMENTS defaults safely", () => {
    assert.equal(FREE_ENTITLEMENTS.plan, "free");
    assert.equal(FREE_ENTITLEMENTS.source, "personal");
    assert.equal(FREE_ENTITLEMENTS.daily_searches, 5);
    assert.equal(FREE_ENTITLEMENTS.quota_period, "daily");
    assert.equal(FREE_ENTITLEMENTS.search_limit, 5);
    assert.equal(FREE_ENTITLEMENTS.search_remaining, 5);
    assert.equal(FREE_ENTITLEMENTS.sync_storage_mb, 0);
    assert.deepEqual(FREE_ENTITLEMENTS.features, {});
  });

  test("PRICING_TIERS and teamMonthlyPoolForSeats match published USD/NGN plans", () => {
    const pro = PRICING_TIERS.find((t) => t.id === "pro")!;
    const team5 = PRICING_TIERS.find((t) => t.id === "team_5")!;
    const team10 = PRICING_TIERS.find((t) => t.id === "team_10")!;

    assert.equal(formatTierPrice(pro, "USD", "monthly"), "$10/mo");
    assert.equal(formatTierPrice(pro, "USD", "yearly"), "$100/yr");
    assert.equal(formatTierPrice(pro, "NGN", "monthly"), "₦10,000/mo");
    assert.equal(formatTierPrice(pro, "NGN", "yearly"), "₦100,000/yr");

    assert.equal(formatTierPrice(team5, "USD", "monthly"), "$25/mo");
    assert.equal(formatTierPrice(team5, "USD", "yearly"), "$250/yr");
    assert.equal(formatTierPrice(team5, "NGN", "monthly"), "₦30,000/mo");
    assert.equal(formatTierPrice(team5, "NGN", "yearly"), "₦300,000/yr");

    assert.equal(formatTierPrice(team10, "USD", "monthly"), "$40/mo");
    assert.equal(formatTierPrice(team10, "USD", "yearly"), "$400/yr");
    assert.equal(formatTierPrice(team10, "NGN", "monthly"), "₦50,000/mo");
    assert.equal(formatTierPrice(team10, "NGN", "yearly"), "₦500,000/yr");

    assert.equal(teamMonthlyPoolForSeats(5), 1500);
    assert.equal(teamMonthlyPoolForSeats(10), 2500);
    assert.equal(teamMonthlyPoolForSeats(15), 3500);
  });

  test("useEntitlementStore has() feature checking", () => {
    const store = useEntitlementStore.getState();

    // Default is free -> has("sync") is false
    assert.equal(store.has("sync"), false);
    assert.equal(store.has("shared_library"), false);

    // Set pro entitlements
    useEntitlementStore.setState({
      entitlements: {
        ...FREE_ENTITLEMENTS,
        plan: "pro",
        features: { sync: true },
      },
      plan: "pro",
    });

    assert.equal(useEntitlementStore.getState().has("sync"), true);
    assert.equal(useEntitlementStore.getState().has("shared_library"), false);

    // Set team entitlements
    useEntitlementStore.setState({
      entitlements: {
        ...FREE_ENTITLEMENTS,
        plan: "team",
        features: { sync: true, shared_library: true },
        pooled: true,
      },
      plan: "team",
    });

    assert.equal(useEntitlementStore.getState().has("sync"), true);
    assert.equal(useEntitlementStore.getState().has("shared_library"), true);
  });

  test("pricing modal state toggles via openPricing and closePricing", () => {
    const store = useEntitlementStore.getState();
    assert.equal(store.pricingOpen, false);
    store.openPricing();
    assert.equal(useEntitlementStore.getState().pricingOpen, true);
    store.closePricing();
    assert.equal(useEntitlementStore.getState().pricingOpen, false);
  });

  test("annualSavingsAmount and maxAnnualSavingsPercent compute yearly savings", () => {
    const pro = PRICING_TIERS.find((t) => t.id === "pro")!;
    const team5 = PRICING_TIERS.find((t) => t.id === "team_5")!;
    assert.equal(annualSavingsAmount(pro, "USD"), 20);
    assert.equal(annualSavingsAmount(pro, "NGN"), 20_000);
    assert.equal(annualSavingsAmount(team5, "USD"), 50);
    assert.equal(annualSavingsAmount(team5, "NGN"), 60_000);
    assert.equal(maxAnnualSavingsPercent(), 17);
  });

  test("formatLicenseError maps RPC error tokens to user-friendly messages", () => {
    assert.match(formatLicenseError(new Error("invalid_license")), /wasn't found/i);
    assert.match(formatLicenseError("license_expired"), /expired/i);
    assert.match(formatLicenseError("license_already_redeemed"), /already been redeemed/i);
    assert.match(formatLicenseError("not_authenticated"), /sign in/i);
  });

  test("formatBillingError hides missing Polar env details behind pilot message", () => {
    assert.match(
      formatBillingError(new Error("Billing provider access token is not configured (missing POLAR_ACCESS_TOKEN in Supabase secrets).")),
      /v1\.0\.0.*license key/i,
    );
    assert.match(formatBillingError(new Error("No Pro product is configured.")), /v1\.0\.0.*license key/i);
    assert.equal(formatBillingError(new Error("Network timed out.")), "Network timed out.");
  });
});
