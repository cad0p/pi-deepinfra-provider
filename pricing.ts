/**
 * DeepInfra service tiers + what a request actually costs.
 *
 * Two things the catalog does not hand you as a ready-to-use rate:
 *
 * 1. **Service tier.** DeepInfra schedules each request on a tier chosen by the
 *    `service_tier` body parameter (API reference: `service_tier: ServiceTier`):
 *    `default` = standard, 1x base price; `flex` = 0.8x base price, for
 *    non-production work; `priority` = 1.5x base price, scheduled ahead of
 *    standard. The server echoes the tier it used in the response.
 * 2. **Discount.** The catalog publishes LIST prices plus a `discount` fraction
 *    (e.g. `0.51` = 51% off), and DeepInfra bills the discounted price: for
 *    `deepseek-ai/DeepSeek-V4.1-Flash-1017` the list is \$0.20/\$0.60/\$0.006
 *    per 1M and the billed standard rate is \$0.098/\$0.294/\$0.003 — which is
 *    exactly list x (1 - 0.51). Verified against `usage.estimated_cost` on a
 *    live flex request (11 prompt + 60 completion tokens -> 1.49744e-05 =
 *    11 x 0.0784/1M + 60 x 0.2352/1M, i.e. standard x 0.8).
 *
 * pi computes the footer cost from `model.cost`, so both factors have to be
 * folded into the rates the extension publishes or the displayed cost is 2x
 * (discount ignored) or 2.55x (discount ignored + flex) the real charge.
 *
 * Framework-free on purpose: no pi imports, so it is unit-tested and
 * typechecked offline (see pricing.test.ts / tsconfig.json).
 */

/** `service_tier` values DeepInfra accepts, with their price multiplier. */
export const SERVICE_TIERS = {
	default: 1,
	flex: 0.8,
	priority: 1.5,
} as const;

export type ServiceTier = keyof typeof SERVICE_TIERS;

export interface ListRates {
	input: number;
	output: number;
	cacheRead: number;
	cacheWrite?: number;
}

export interface EffectiveRates {
	input: number;
	output: number;
	cacheRead: number;
	cacheWrite: number;
}

const round4 = (n: number) => Math.round(n * 10_000) / 10_000;

/** The catalog's per-tier price multipliers (`rate_per_service_tier_*`).
 * A model that does not offer a tier simply omits the field. */
export interface TierRatePricing {
	rate_per_service_tier_flex?: number | null;
	rate_per_service_tier_priority?: number | null;
}

/**
 * A catalog entry's prices, in the catalog's own units: cents per token for the
 * input/output rates and a fraction of the input rate for cached input.
 */
export interface CatalogPricing extends TierRatePricing {
	cents_per_input_token?: number | null;
	cents_per_output_token?: number | null;
	rate_per_input_token_cached?: number | null;
	discount?: number | null;
}

const centsPerMillion = (cents: number | null | undefined) =>
	(typeof cents === "number" && Number.isFinite(cents) ? cents : 0) * 10_000;

/**
 * Catalog prices (cents per token) as the $ per 1M tokens `effectiveRates` takes.
 * Cached input is published as a fraction of the input rate; a model without a
 * cache discount bills cached tokens at the input rate.
 */
export function listRatesFromCents(pricing: CatalogPricing | null | undefined): ListRates {
	const input = centsPerMillion(pricing?.cents_per_input_token);
	const cached = pricing?.rate_per_input_token_cached;
	return {
		input,
		output: centsPerMillion(pricing?.cents_per_output_token),
		cacheRead: typeof cached === "number" && Number.isFinite(cached) ? input * cached : input,
	};
}

/**
 * Multiplier for one tier: DeepInfra's published rate when the catalog carries a
 * usable one, otherwise this module's fallback (`SERVICE_TIERS`). A published
 * rate wins because DeepInfra can reprice a tier without this package shipping.
 */
export function tierMultiplier(tier: ServiceTier, published?: number | null): number {
	if (tier !== "default" && typeof published === "number" && Number.isFinite(published) && published > 0) {
		return published;
	}
	return SERVICE_TIERS[tier];
}

/** The catalog's published multiplier for one tier, if it has one. */
export function catalogTierMultiplier(
	pricing: TierRatePricing | null | undefined,
	tier: ServiceTier,
): number | undefined {
	if (tier === "default") return undefined;
	const published = tier === "flex" ? pricing?.rate_per_service_tier_flex : pricing?.rate_per_service_tier_priority;
	return typeof published === "number" ? published : undefined;
}

/**
 * List rates -> the rates DeepInfra actually bills, for one tier.
 *
 * `discount` is the catalog's fraction off list (0.51 = 51% off); null,
 * undefined, 0 or out-of-range values mean "no discount". `cacheRead` falls
 * back to the input rate only when the catalog omits it, exactly as the
 * previous mapping did.
 */
export function effectiveRates(
	list: ListRates,
	discount: number | null | undefined,
	tier: ServiceTier,
	/** Tier multiplier as published by the catalog; falls back to `SERVICE_TIERS`. */
	publishedMultiplier?: number | null,
): EffectiveRates {
	const discountFactor = discount !== null && discount !== undefined && discount > 0 && discount < 1 ? 1 - discount : 1;
	const factor = discountFactor * tierMultiplier(tier, publishedMultiplier);
	return {
		input: round4(list.input * factor),
		output: round4(list.output * factor),
		cacheRead: round4((list.cacheRead ?? list.input) * factor),
		cacheWrite: round4((list.cacheWrite ?? 0) * factor),
	};
}
