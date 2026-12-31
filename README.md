# @cad0p/pi-deepinfra-provider

[DeepInfra](https://deepinfra.com) as a [pi](https://github.com/earendil-works/pi)
provider: every chat model DeepInfra serves (90 today, from DeepSeek, Qwen, Llama,
Gemma and Mistral to hosted Claude and Gemini), discovered from the live catalog and
priced at what DeepInfra actually bills — with flex and priority selectable as models
of their own.

This package is a fork of [puetsua/pi-deepinfra](https://github.com/puetsua/pi-deepinfra);
[Relation to upstream](#relation-to-upstream) lists what the fork changes.

## Install

Requires [pi](https://github.com/earendil-works/pi).

```bash
pi install npm:@cad0p/pi-deepinfra-provider@next
```

or from source:

```bash
pi install git:github.com/cad0p/pi-deepinfra-provider
```

1. Authenticate — either:

   - **Interactive**: inside pi, run `/login deepinfra` and paste your API key
     (from https://deepinfra.com/dash/api_keys). The key is stored in
     `~/.pi/agent/auth.json`.
   - **Environment**: set `DEEPINFRA_API_KEY` in your shell.

   If a `deepinfra` `api_key` entry already exists in `~/.pi/agent/auth.json`,
   it is picked up automatically.

2. Restart pi (or `/reload`), then select a model:

   ```
   /model deepinfra/deepseek-ai/DeepSeek-V4.1-Flash-1017
   ```

## What you get

| Feature | Notes |
|---|---|
| **Model catalog** | Every live chat model in DeepInfra's catalog: 90 today, which become 175 picker entries once service tiers are counted. Startup registers a curated fallback list and never blocks on the network; the live catalog is fetched at session start, swapped in, and cached at `~/.pi/agent/cache/deepinfra-models.json` so later startups have it immediately (needed by clients that pick a model right after spawn, e.g. RPC `set_model`). The catalog is public — **no API key required** to list models, so they are there the moment a key is added. Embeddings, image/TTS/STT/video models are excluded, as are retired entries (`deprecated` / `replaced_by`). |
| **Service tiers as models** | A model gets one entry per tier it actually offers, so the tier is chosen by choosing a model — it works with `/model`, scoped models, subagents and fallback chains, and lets two tiers of the same model coexist. `deepinfra/<id>` is the default tier, `deepinfra/<id>-flex` flex (0.8x, non-production) and `deepinfra/<id>-priority` priority (1.5x). Availability comes from the catalog's `flex`/`priority` tags: DeepInfra serves an unsupported tier on the default tier at the default price, so the 40 of 90 chat models tagged with neither get the bare id only. The tier travels as the `service_tier` body parameter and the request's `model` is rewritten back to the catalog id (pi sends `model.id`, so a suffixed id would be a `404 model_not_found`); each entry carries its own tier-adjusted rates, so pi's cost is the billed cost. |
| **Cost tracking** | The rates published to pi are what DeepInfra bills: catalog **list** price x the published `discount` x the tier multiplier, in $ per 1M tokens, cached input included. Checked against the API's own `usage.estimated_cost`. |
| **Thinking levels** | The full `reasoning_effort` vocabulary: `off → none`, and `minimal`/`low`/`medium`/`high`/`xhigh`/`max` pass through by name. DeepInfra validates one global enum for every chat model — an invalid value answers HTTP 422 with `none, minimal, low, medium, high, xhigh, max` — so `Ctrl+P` and `/model` cycling offer every level, `max` included. |
| **Vision** | `multimodal`-tagged models accept image input. |
| **Tool calling** | Standard OpenAI `tools` / `tool_choice`. |
| **Streaming** | `openai-completions`; SSE streaming, with `reasoning_content` thinking deltas on reasoning models. |
| **No statusline** | The extension adds no footer of its own: pi already renders session tokens and cost, and DeepInfra's monthly spend lives on its dashboard. It makes no `/payment` calls. |

## Configuration

- **API key**: `/login deepinfra`, `DEEPINFRA_API_KEY`, or an `auth.json`
  credential. A stored key wins over the environment variable.
- **Service tier**: pick the model id — `deepinfra/<id>-flex` or
  `deepinfra/<id>-priority`; the bare id is the default tier. No env var, no
  restart and no hidden state: the id says what you pay.

  ```
  /model deepinfra/deepseek-ai/DeepSeek-V4.1-Flash-1017-flex
  pi --model deepinfra/deepseek-ai/DeepSeek-V4.1-Flash-1017-priority "…"
  ```

  Only the tiers a model advertises are listed, so a model without the `flex`
  tag has no `-flex` entry to pick.
- **Per-model overrides** (prices, context, max tokens, thinking levels): the
  standard pi `~/.pi/agent/models.json` mechanism, e.g.:

  ```json
  {
    "providers": {
      "deepinfra": {
        "modelOverrides": {
          "deepseek-ai/DeepSeek-V4.1-Flash-1017": {
            "contextWindow": 400000
          }
        }
      }
    }
  }
  ```

  An override on the bare id is inherited by that model's tier variants; one on
  a variant id wins field by field. Note: `models.json` `models` entries replace
  the extension's models for this provider — set a full `models` list there if
  you use it.

## Relation to upstream

This is a fork of [puetsua/pi-deepinfra](https://github.com/puetsua/pi-deepinfra).
Its design carries over unchanged: catalog discovery and caching, `/login`
wiring, the `openai-completions` compat flags, and the model-mapping shape. The
fork changes four things, each verified against the live API:

1. **Service tiers are models.** Upstream never sends `service_tier`, so every
   request runs on the default tier. The fork registers the tiers each model
   advertises — `<id>-flex` and `<id>-priority` — each with its own
   `samplingParams` and rates, while the wire id stays the catalog id
   (`wire.ts`), since DeepInfra rejects the suffixed siblings. Registering a
   tier a model does not offer would advertise a discount DeepInfra never bills:
   an unsupported tier is served, and charged, as `default`.
2. **Real costs.** Upstream maps catalog list prices straight into `model.cost`,
   ignoring the catalog's `discount` field, so the footer reads about twice the
   real charge. The fork folds in the discount and the tier multiplier
   (`pricing.ts`).
3. **Thinking levels cover the whole enum.** Upstream maps only `off → none`, so
   pi's `getSupportedThinkingLevels()` stops at `high` (pi offers `xhigh`/`max`
   only when `thinkingLevelMap` names them explicitly) and a `max` request is
   silently clamped. The live validator accepts the whole enum for every chat
   model, so the fork maps all of it (`thinking.ts`).
4. **No footer.** Upstream renders `↑in ↓out · $cost · M: $spent` next to pi's
   own `↑in ↓out $cost`; the monthly figure is on the DeepInfra dashboard. The
   fork drops the statusline, the `/deepinfra-billing` command, the
   per-message recomputation and the `/payment/*` calls.

## Development

```bash
pnpm install --frozen-lockfile
pnpm check   # tsc --noEmit (framework-free modules; pi-importing files are excluded)
pnpm test    # node --test (offline)
```

See [docs/verification.md](docs/verification.md) for the CI gates and the
live-proof checklist per change type.

## License

MIT — see [LICENSE](LICENSE). Original work © 2026 puetsua.
