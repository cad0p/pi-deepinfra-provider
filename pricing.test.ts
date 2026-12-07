import assert from "node:assert/strict";
import { test } from "node:test";

import {
	catalogTierMultiplier,
	effectiveRates,
	listRatesFromCents,
	SERVICE_TIERS,
	tierMultiplier,
} from "./pricing.ts";

test("tiers carry DeepInfra's published multipliers", () => {
	assert.deepEqual(SERVICE_TIERS, { default: 1, flex: 0.8, priority: 1.5 });
});

test("discount is applied (list 0.20/0.60/0.006 with 51% off -> 0.098/0.294/0.0029)", () => {
	const rates = effectiveRates({ input: 0.2, output: 0.6, cacheRead: 0.006 }, 0.51, "default");
	assert.equal(rates.input, 0.098);
	assert.equal(rates.output, 0.294);
	assert.equal(rates.cacheRead, 0.0029);
	assert.equal(rates.cacheWrite, 0);
});

test("flex is 0.8x the discounted rate, matching DeepInfra's live estimate", () => {
	// Live check: 11 prompt + 60 completion tokens on flex cost 1.49744e-05
	// = 11 x 0.0784/1M + 60 x 0.2352/1M.
	const rates = effectiveRates({ input: 0.2, output: 0.6, cacheRead: 0.006 }, 0.51, "flex");
	assert.equal(rates.input, 0.0784);
	assert.equal(rates.output, 0.2352);
	const expected = (11 * rates.input + 60 * rates.output) / 1_000_000;
	assert.ok(Math.abs(expected - 1.49744e-05) < 1e-12, `estimated cost drifted: ${expected}`);
});

test("priority is 1.5x the discounted rate", () => {
	const rates = effectiveRates({ input: 0.2, output: 0.6, cacheRead: 0.006 }, 0.51, "priority");
	assert.equal(rates.input, 0.147);
	assert.equal(rates.output, 0.441);
});

test("no discount means list price, per tier", () => {
	assert.deepEqual(effectiveRates({ input: 0.2, output: 0.6, cacheRead: 0.006 }, undefined, "default"), {
		input: 0.2,
		output: 0.6,
		cacheRead: 0.006,
		cacheWrite: 0,
	});
	// 0, out-of-range and negative discounts are all "no discount", never a
	// free model or a negative rate.
	for (const bad of [0, 1, 1.5, -0.2]) {
		const rates = effectiveRates({ input: 0.2, output: 0.6, cacheRead: 0.006 }, bad, "default");
		assert.equal(rates.input, 0.2, `discount ${bad} should be ignored`);
	}
});

test("cacheRead falls back to the input rate when the catalog omits it", () => {
	const rates = effectiveRates({ input: 0.2, output: 0.6, cacheRead: 0.2 }, null, "default");
	assert.equal(rates.cacheRead, 0.2);
});

test("catalog cents per token convert to $ per 1M tokens", () => {
	// Live catalog entry deepseek-ai/DeepSeek-V4.1-Flash-1017: 2e-05 cents in,
	// 6e-05 cents out, cached input at 0.03x the input rate.
	const rates = listRatesFromCents({
		cents_per_input_token: 2e-05,
		cents_per_output_token: 6e-05,
		rate_per_input_token_cached: 0.03,
	});
	assert.equal(rates.input, 0.2);
	assert.equal(rates.output, 0.6);
	assert.ok(Math.abs(rates.cacheRead - 0.006) < 1e-9, `cached rate drifted: ${rates.cacheRead}`);
});

test("a model without a cache discount bills cached tokens at the input rate", () => {
	const rates = listRatesFromCents({ cents_per_input_token: 1e-05, cents_per_output_token: 3.2e-05 });
	assert.equal(rates.input, 0.1);
	assert.equal(rates.cacheRead, 0.1);
});

test("missing or malformed catalog prices are zero, never NaN", () => {
	assert.deepEqual(listRatesFromCents(undefined), { input: 0, output: 0, cacheRead: 0 });
	const rates = listRatesFromCents({
		cents_per_input_token: null,
		cents_per_output_token: Number.NaN,
		rate_per_input_token_cached: null,
	});
	assert.deepEqual(rates, { input: 0, output: 0, cacheRead: 0 });
});

test("the catalog's published tier multiplier wins over the fallback", () => {
	// A model that repriced flex to 0.7 must be billed at 0.7, not 0.8.
	const rates = effectiveRates({ input: 1, output: 2, cacheRead: 0.5 }, undefined, "flex", 0.7);
	assert.equal(rates.input, 0.7);
	assert.equal(rates.output, 1.4);
	assert.equal(rates.cacheRead, 0.35);
	assert.deepEqual(catalogTierMultiplier({ rate_per_service_tier_flex: 0.7 }, "flex"), 0.7);
});

test("a missing or unusable published multiplier falls back per tier", () => {
	assert.equal(tierMultiplier("flex"), 0.8);
	assert.equal(tierMultiplier("priority"), 1.5);
	assert.equal(tierMultiplier("default", 0.8), 1);
	for (const bad of [null, undefined, 0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
		assert.equal(tierMultiplier("flex", bad), 0.8, `multiplier ${String(bad)} should be ignored`);
	}
	// Default tier never takes a published multiplier.
	assert.equal(catalogTierMultiplier({ rate_per_service_tier_flex: 0.7 }, "default"), undefined);
	assert.equal(catalogTierMultiplier({ rate_per_service_tier_priority: 1.5 }, "priority"), 1.5);
	assert.equal(catalogTierMultiplier({}, "priority"), undefined);
});
