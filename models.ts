/**
 * DeepInfra model catalog: fetch + mapping to pi Model<> objects.
 *
 * The catalog endpoint (https://api.deepinfra.com/models/list) is public and
 * returns everything we need per model: the context window, capability tags
 * (reasoning / multimodal / text-generation), list pricing with the billed
 * discount, and — unlike the OpenAI-shaped /v1/openai/models view — the service
 * tiers each model actually offers with their own price multipliers.
 */

import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import type { Model } from "@earendil-works/pi-ai";
import { getAgentDir } from "@earendil-works/pi-coding-agent";

import { applyOverride, type ModelOverride, parseModelsJson, pickOverrides } from "./overrides";
import {
	catalogTierMultiplier,
	type CatalogPricing,
	effectiveRates,
	listRatesFromCents,
	type ServiceTier,
} from "./pricing";
import { tierModelId, tierModelName, tiersFor } from "./tiers";
// The tier lives on the model entry, but the wire id must stay the catalog id.
import { tierWireParams } from "./wire";
// Complete reasoning_effort map — see ./thinking.ts (xhigh/max are opt-in in
// pi, so an incomplete map silently caps the selector at "high").
import { THINKING_LEVEL_MAP } from "./thinking";

export const PROVIDER_ID = "deepinfra";
export const BASE_URL = "https://api.deepinfra.com/v1/openai";
export const CATALOG_URL = "https://api.deepinfra.com/models/list";

/** Chat models only — embeddings, image-gen, TTS, STT, video are out of scope. */
const CHAT_TYPE = "text-generation";

/**
 * One entry of https://api.deepinfra.com/models/list. Prices are list prices in
 * **cents per token**, so `$ per 1M tokens = cents x 10_000`. The endpoint also
 * lists retired models (`deprecated` / `replaced_by`) that /v1/openai/models
 * hides, so those are filtered out below.
 */
export interface DeepInfraCatalogModel {
	model_name: string;
	type?: string;
	tags?: string[];
	/** Context window; the catalog reports one limit for context and output. */
	max_tokens?: number | null;
	private?: number;
	deprecated?: string | number | null;
	replaced_by?: string | null;
	/** List prices in the catalog's units — see `listRatesFromCents`. */
	pricing?: CatalogPricing | null;
}

/**
 * /models/list answers with a bare array. The OpenAI-shaped
 * /v1/openai/models view wraps the same entries in `{ data }`; accept both so a
 * proxy or a future shape change cannot break discovery.
 */
export type DeepInfraCatalog = DeepInfraCatalogModel[] | { data?: DeepInfraCatalogModel[] };

/** Catalog entries from either response shape. */
export function catalogEntries(catalog: DeepInfraCatalog): DeepInfraCatalogModel[] {
	return Array.isArray(catalog) ? catalog : (catalog.data ?? []);
}

/**
 * One model entry per service tier, so the tier is chosen by picking a model
 * (works with `/model`, scoped models, subagents and fallback chains) instead
 * of being ambient process state:
 *
 *   `deepinfra/<id>`            default tier, 1x base price
 *   `deepinfra/<id>-flex`       flex tier, 0.8x base price
 *   `deepinfra/<id>-priority`   priority tier, 1.5x base price
 *
 * pi computes cost from `model.cost` and ignores DeepInfra's per-response
 * `usage.estimated_cost`, so each entry has to carry its own tier-adjusted
 * rates (see ./pricing.ts).
 */
/**
 * models.json `modelOverrides` for this provider. Read once per catalog build.
 * pi applies the VARIANT's own override afterwards; this map is what makes the
 * BASE id's override reach its tier variants (see ./overrides.ts).
 */
function readModelOverrides(): Record<string, ModelOverride> {
	try {
		return pickOverrides(parseModelsJson(readFileSync(join(getAgentDir(), "models.json"), "utf8")), PROVIDER_ID);
	} catch {
		return {};
	}
}

/** "deepseek-ai/DeepSeek-V4-Flash-0731" -> "DeepSeek-V4-Flash-0731" */
export function displayName(id: string): string {
	const tail = id.split("/").pop() ?? id;
	return tail;
}

/**
 * Compatibility flags required by DeepInfra's OpenAI-compatible API
 * (verified against the live endpoint + pi-ai's openai-completions serializer):
 * - maxTokensField: "max_tokens"     (DeepInfra does not use max_completion_tokens)
 * - supportsStore: false             (don't send OpenAI's `store` param)
 * - supportsDeveloperRole: false     (DeepInfra documents system/user/assistant/tool)
 * - supportsReasoningEffort: true    (top-level reasoning_effort param)
 */
export const DEEPINFRA_COMPAT = {
	maxTokensField: "max_tokens",
	supportsStore: false,
	supportsDeveloperRole: false,
	supportsReasoningEffort: true,
} as const;

/** One catalog entry -> one model entry for a given service tier. */
export function mapCatalogModelTier(
	raw: DeepInfraCatalogModel,
	tier: ServiceTier,
	overrides: Record<string, ModelOverride> = {},
): Model<"openai-completions"> {
	const tags = raw.tags ?? [];
	const reasoning = tags.includes("reasoning");
	const hasVision = tags.includes("multimodal") || tags.includes("vision") || tags.includes("vlm");
	const baseName = displayName(raw.model_name);
	// Catalog prices are LIST prices: fold in the published discount, the tier
	// multiplier DeepInfra publishes for this model, and the tier itself, so
	// model.cost is what DeepInfra actually bills.
	const cost = effectiveRates(
		listRatesFromCents(raw.pricing),
		raw.pricing?.discount,
		tier,
		catalogTierMultiplier(raw.pricing, tier),
	);

	const model: Model<"openai-completions"> = {
		id: tierModelId(raw.model_name, tier),
		name: tierModelName(baseName, tier),
		api: "openai-completions",
		provider: PROVIDER_ID,
		baseUrl: BASE_URL,
		reasoning,
		thinkingLevelMap: reasoning ? THINKING_LEVEL_MAP : undefined,
		input: hasVision ? ["text", "image"] : ["text"],
		cost,
		contextWindow: raw.max_tokens ?? 128_000,
		maxTokens: raw.max_tokens ?? 4096,
		compat: DEEPINFRA_COMPAT,
		// The tier travels with the model entry; default sends nothing. pi assigns
		// samplingParams last, so this also rewrites the request's `model` back to
		// the catalog id (a suffixed id is a 404 at DeepInfra) — see ./wire.ts.
		samplingParams: tierWireParams(raw.model_name, tier),
	};
	// Inherit the base id's override; pi layers the variant's own one on top.
	return tier === "default" ? model : applyOverride(model, overrides[raw.model_name]);
}

/** One catalog entry -> one entry per tier the model offers (see `tiersFromTags`). */
export function mapCatalogModel(
	raw: DeepInfraCatalogModel,
	overrides: Record<string, ModelOverride> = {},
): Model<"openai-completions">[] {
	return tiersFor(raw.model_name, raw.tags).map((tier) => mapCatalogModelTier(raw, tier, overrides));
}

/** A catalog entry Pi can serve: a live, non-private chat model. */
export function isChatModel(raw: DeepInfraCatalogModel): boolean {
	return raw.type === CHAT_TYPE && !raw.private && !raw.deprecated && !raw.replaced_by && !!raw.model_name;
}

/**
 * Fetch and map the live catalog. Throws on network/parse errors.
 *
 * Honors an external abort signal (e.g. pi's session context) in addition to a
 * hard 15s timeout so a stalled catalog request is never able to block the
 * caller for longer than the timeout. Called lazily at session start to swap
 * the live catalog into the provider — never awaited during startup.
 */
export async function fetchDeepInfraModels(signal?: AbortSignal): Promise<Model<"openai-completions">[]> {
	const timeout = AbortSignal.timeout(15_000);
	const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;
	const response = await fetch(CATALOG_URL, { signal: combined });
	if (!response.ok) {
		throw new Error(`catalog fetch failed: HTTP ${response.status}`);
	}
	const catalog = (await response.json()) as DeepInfraCatalog;
	const chat = catalogEntries(catalog).filter(isChatModel);
	writeCatalogCache(chat);
	const overrides = readModelOverrides();
	return chat.flatMap((raw) => mapCatalogModel(raw, overrides));
}

/**
 * On-disk copy of the last successfully fetched catalog
 * (~/.pi/agent/cache/deepinfra-models.json). Read synchronously at extension
 * load so models seen on a previous run resolve immediately — clients that
 * select a model right after spawning pi (e.g. `pi --mode rpc` + `set_model`,
 * or `enabledModels` patterns in settings.json) would otherwise race the lazy
 * catalog fetch and get "Model not found". Raw catalog entries are stored so
 * mapping changes apply without invalidating the cache.
 */
export const CATALOG_CACHE_PATH = join(getAgentDir(), "cache", "deepinfra-models.json");

interface CatalogCacheFile {
	fetchedAt: number;
	data: DeepInfraCatalogModel[];
}

/** Cached catalog models, or undefined when no usable cache exists. Never throws. */
export function readCachedModels(): Model<"openai-completions">[] | undefined {
	try {
		const cache = JSON.parse(readFileSync(CATALOG_CACHE_PATH, "utf8")) as CatalogCacheFile;
		if (!Array.isArray(cache.data) || cache.data.length === 0) return undefined;
		const overrides = readModelOverrides();
		return cache.data.flatMap((raw) => mapCatalogModel(raw, overrides));
	} catch {
		return undefined;
	}
}

/** Best-effort atomic write; a failed cache write must never fail the fetch. */
function writeCatalogCache(data: DeepInfraCatalogModel[]): void {
	if (data.length === 0) return;
	try {
		mkdirSync(dirname(CATALOG_CACHE_PATH), { recursive: true });
		const tmp = `${CATALOG_CACHE_PATH}.${process.pid}.tmp`;
		const file: CatalogCacheFile = { fetchedAt: Date.now(), data };
		writeFileSync(tmp, JSON.stringify(file));
		renameSync(tmp, CATALOG_CACHE_PATH);
	} catch {
		// ignore: next successful fetch retries
	}
}

/**
 * Curated fallback list used before the first successful catalog fetch (no
 * cache yet) and when the catalog is unreachable (offline, DNS, etc.).
 * List prices captured from the live catalog — no discount is known offline, so
 * only the service-tier multiplier is applied (see ./pricing.ts).
 */
export function fallbackModels(): Model<"openai-completions">[] {
	// id, ctx, max, $in, $out, reasoning, vision, tier tags the catalog publishes
	const entries: Array<[string, number, number, number, number, boolean, boolean, string[]]> = [
		["deepseek-ai/DeepSeek-V4-Flash-0731", 1_048_576, 1_048_576, 0.09, 0.18, true, false, ["flex", "priority"]],
		["deepseek-ai/DeepSeek-V3-0324", 163_840, 163_840, 0.24, 0.9, false, false, ["flex", "priority"]],
		["deepseek-ai/DeepSeek-R1-0528", 163_840, 163_840, 0.5, 2.15, true, false, ["flex"]],
		["Qwen/Qwen3-235B-A22B-Thinking-2507", 262_144, 262_144, 0.23, 2.3, true, false, ["flex", "priority"]],
		["Qwen/Qwen2.5-72B-Instruct", 32_768, 32_768, 0.36, 0.4, false, false, ["flex"]],
		["meta-llama/Llama-3.3-70B-Instruct", 131_072, 131_072, 0.2, 0.32, false, false, []],
		["meta-llama/Llama-4-Maverick-17B-128E-Instruct-FP8", 1_048_576, 1_048_576, 0.2, 0.8, false, true, ["flex", "priority"]],
		["google/gemma-3-27b-it", 131_072, 131_072, 0.08, 0.16, false, true, ["flex", "priority"]],
		["mistralai/Mistral-Small-3.2-24B-Instruct-2506", 131_072, 131_072, 0.075, 0.2, false, false, ["flex", "priority"]],
		["google/gemini-3.1-pro", 1_000_000, 1_000_000, 2.0, 12.0, true, true, []],
	];

	return entries.flatMap(([id, contextWindow, maxTokens, input, output, reasoning, vision, tierTags]) =>
		tiersFor(id, tierTags).map((tier) => ({
			id: tierModelId(id, tier),
			name: tierModelName(displayName(id), tier),
			api: "openai-completions" as const,
			provider: PROVIDER_ID,
			baseUrl: BASE_URL,
			reasoning,
			thinkingLevelMap: reasoning ? THINKING_LEVEL_MAP : undefined,
			input: vision ? (["text", "image"] as const) : (["text"] as const),
			cost: effectiveRates({ input, output, cacheRead: input }, undefined, tier, catalogTierMultiplier(undefined, tier)),
			contextWindow,
			maxTokens,
			compat: DEEPINFRA_COMPAT,
			samplingParams: tierWireParams(id, tier),
		})),
	);
}
