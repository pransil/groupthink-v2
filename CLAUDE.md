# Groupthink (TypeScript / Deno / React) — Project Briefing for Claude Code

This document gives you full context on the **TypeScript rewrite** of Groupthink so you can build it
without prior conversation history. It is a port of a working Python + PyQt6 application; the
original lives one directory up and is the behavioral reference.

---

## What This App Does

Groupthink is a **local-first research assistant** that:

1. Manages multiple independent research **topics**, each in its own directory of Markdown files
2. Sends research prompts to **multiple LLMs concurrently** (Claude, GPT, Gemini, DeepSeek)
3. Performs **web searches** via the Tavily API to ground research in current sources
4. Runs a **GroupThink iteration**: collects all LLM outputs, sends them back to all LLMs asking
   each to verify facts, improve the research, and synthesize — then produces a single best final
   summary
5. Tracks **token usage and estimated cost** per topic
6. Saves every output as **plain Markdown files** on the local filesystem, organized by topic and
   iteration number

The Markdown-on-disk format is a hard requirement: outputs must be readable and editable outside the
app, and the on-disk layout below must stay byte-compatible with the Python version so existing
topic directories keep working.

---

## Tech Stack

| Layer      | Choice                                                     | Reason                                                                   |
| ---------- | ---------------------------------------------------------- | ------------------------------------------------------------------------ |
| Language   | TypeScript (strict)                                        | One language across server + UI                                          |
| Runtime    | Deno 2.x                                                   | Native TS, secure permissions, built-in test/fmt/lint, `npm:` specifiers |
| Server     | Hono                                                       | Tiny, fast, first-class Deno + SSE support                               |
| LLM SDKs   | `npm:@anthropic-ai/sdk`, `npm:openai`, `npm:@google/genai` | Claude / GPT / DeepSeek (OpenAI-compatible) / Gemini                     |
| Web search | Tavily REST (`fetch`)                                      | No official Deno SDK needed; REST is trivial                             |
| Frontend   | React 19 + Vite                                            | Modern SPA, fast HMR                                                     |
| Streaming  | Server-Sent Events (SSE)                                   | Push per-LLM progress to the UI as each model finishes                   |
| Config     | `.env` via Deno `--env-file`                               | API keys never hardcoded                                                 |
| File I/O   | `Deno.readTextFile` / `writeTextFile`                      | All persistent outputs are plain Markdown                                |

### Architecture in one sentence

A **Deno backend** owns all LLM dispatch, web search, cost tracking, and filesystem I/O, and exposes
an HTTP + SSE API; a **React/Vite frontend** is a thin client that renders topics, triggers
iterations, and streams live progress. Both share TypeScript types from `shared/`.

> Why not Tauri/Electron? Keep it a local web app first (open `localhost` in a browser). A desktop
> shell can be added later by wrapping the Deno server in a webview without touching core logic.

---

## Project Structure

```
groupthink-ts/                  ← rewrite root
├── CLAUDE.md                   ← this file
├── deno.json                   ← tasks, import map, fmt/lint config
├── deno.lock
├── .env.example                ← copy to .env and fill in keys
├── .env                        ← real keys (never commit)
│
├── shared/
│   └── types.ts                ← DTOs shared by server + web (LLMResponse, IterationResult, …)
│
├── server/
│   ├── main.ts                 ← Hono app + entry point
│   ├── config.ts               ← env keys, model tiers, pricing, enabledLlms()
│   ├── routes/
│   │   ├── topics.ts           ← CRUD over topics + file reads
│   │   └── iterations.ts       ← POST run iteration (SSE progress stream)
│   └── core/
│       ├── topicManager.ts     ← filesystem lifecycle for a topic
│       ├── llmRouter.ts        ← concurrent LLM dispatch (pure logic, injectable clients)
│       ├── providerClients.ts  ← real SDK wiring; ONLY file that imports the npm SDKs
│       ├── groupthink.ts       ← GT orchestration loop
│       ├── webSearch.ts        ← Tavily integration
│       ├── costTracker.ts      ← token/cost accounting per topic
│       └── sessionManager.ts   ← in-memory open-topic registry + run state
│
├── web/                        ← React + Vite frontend
│   ├── index.html
│   ├── vite.config.ts
│   ├── package.json
│   └── src/
│       ├── main.tsx
│       ├── App.tsx
│       ├── api/client.ts       ← typed fetch + SSE wrappers
│       ├── hooks/useIterationStream.ts
│       └── components/
│           ├── Sidebar.tsx          ← topic list
│           ├── TopicPanel.tsx       ← prompt input + run controls
│           ├── IterationView.tsx    ← side-by-side LLM outputs
│           ├── MarkdownView.tsx     ← render .md to HTML
│           └── CostWidget.tsx       ← per-topic cost display
│
├── tests/
│   ├── topicManager.test.ts
│   ├── llmRouter.test.ts
│   └── groupthink.test.ts
│
└── topics/                     ← research output (gitignored)
    └── <topic-slug>/
        ├── topic.md                       ← current topic definition
        ├── topic_v01.md                   ← archived prior versions
        ├── sources.md                     ← running list of useful sources
        ├── costs.json                     ← accumulated usage/cost records
        ├── iter_01_claude.md
        ├── iter_01_gpt.md
        ├── iter_01_gemini.md
        ├── iter_01_deepseek.md
        ├── iter_01_groupthink_input.md    ← all outputs combined, sent back to LLMs
        ├── iter_01_groupthink_claude.md   ← each LLM's GT response
        ├── iter_01_groupthink_gpt.md
        ├── iter_01_groupthink_gemini.md
        ├── iter_01_groupthink_deepseek.md
        ├── iter_01_summary.md             ← final synthesized summary
        └── iter_02_...                    ← next iteration
```

---

## Core Modules — What to Build (ports of the Python originals)

### `shared/types.ts`

Single source of truth for objects crossing the server↔web boundary:

- `LlmResponse` — `{ llm, content, elapsed, error?, model, inputTokens, outputTokens }` plus derived
  `ok` and `costUsd` (compute on the server; send as fields).
- `IterationResult` —
  `{ iteration, topicSlug, query, initialResponses, groupthinkResponses,
  searchResult?, files, summary, errors }`.
- `SearchResult`, `UsageRecord`, `TopicSummary`, and the **SSE event** union (`search_started`,
  `llm_done`, `phase_done`, `summary_done`, `error`, …).

### `server/config.ts`

- Reads keys from env: `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `GEMINI_API_KEY` (or
  `GOOGLE_API_KEY`), `DEEPSEEK_API_KEY`, `TAVILY_API_KEY`.
- `enabledLlms()` returns only LLMs whose key is present (app must work with any subset).
- `MODEL_TIERS` — `high` / `medium` / `quick` per LLM (mirror the Python `config.py`).
- `MODEL_PRICING` + `tokenCost(model, inTok, outTok)` for cost estimates (display only).
- DeepSeek uses the OpenAI-compatible base URL `https://api.deepseek.com`.
- `TOPICS_DIR` configurable via `GROUPTHINK_TOPICS_DIR`.

### `server/core/topicManager.ts` — `TopicManager`

Filesystem lifecycle for one topic. Keep the on-disk layout identical to Python:

- `TopicManager.create(name, description)` — slugify name, write initial `topic.md` + `sources.md`
- `TopicManager.load(slug)` / `TopicManager.listAll()`
- `updateTopic(content)` — auto-archive old `topic.md` → `topic_v01.md`, `topic_v02.md`, …
- `appendSource(url, notes)` — append to `sources.md`
- `iterFile / writeIterFile / readIterFile / iterFilesFor(iteration)`
- `currentIteration()` / `nextIteration()` (parse `iter_NN_*.md`)
- Slug rule: lowercase, strip punctuation, spaces→hyphens, collapse hyphens, cap 80 chars.

### `server/core/llmRouter.ts` — `LLMRouter`

- `BaseLLM` interface: `query(prompt, system?) => Promise<LlmResponse>`.
- Concrete `ClaudeLLM`, `GptLLM`, `GeminiLLM`, `DeepSeekLLM`. Each takes an **injected client**
  matching a minimal interface (`ClaudeClient` / `OpenAiClient` / `GeminiClient`) that the real SDKs
  satisfy structurally. The npm SDKs are imported only from `providerClients.ts` (via
  `createDefaultClient` / `createDefaultClients`), so the test graph stays SDK-free and runs
  offline.
  - **Errors never throw** — catch and return an `LlmResponse` with `error` set.
  - Capture `inputTokens` / `outputTokens` from each SDK's usage object.
  - Claude supports an optional extended-thinking budget (sets `temperature: 1`, bumps `maxTokens`).
  - Newer GPT/“reasoning” models use `max_completion_tokens` (no `temperature`) and a `developer`
    role instead of `system` — gate these by a model-name allowlist (see Python).
  - Gemini concatenates `system` + `prompt`; optional thinking budget via `ThinkingConfig`.
  - DeepSeek = OpenAI SDK pointed at the DeepSeek base URL.
- `buildLlms({ names?, models?, extras? })` factory + `LLMRouter.queryAll()` / `queryOne()`.
  `queryAll` fans out with `Promise.all` (responses already capture errors).

### `server/core/webSearch.ts` — `WebSearch`

- Thin `fetch` wrapper over the Tavily `/search` endpoint (`search_depth: "advanced"`,
  `include_answer: true`, optional `include_raw_content`).
- `search()` returns a `SearchResult` (never throws), `searchAndSave(query, topic)` also appends
  discovered URLs to the topic's `sources.md`.
- `toMarkdown()` renders the answer + ranked sources (snippet vs full-content char limits).

### `server/core/groupthink.ts` — `GroupThink`

The orchestration loop (see detailed spec below). Emits progress events through an optional callback
so `routes/iterations.ts` can forward them as SSE. Never throws — all failures land in
`IterationResult.errors`.

### `server/core/costTracker.ts` — `CostTracker`

- Loads/persists `<topic>/costs.json` (`{ records: UsageRecord[] }`).
- `addResponses(responses, iteration, phase)` where phase ∈ `initial | groupthink | synthesis`.
- `totalCost()`, `costByLlm()`, `totalTokens()`.

### `server/core/sessionManager.ts` — `SessionManager`

- In-memory registry of open topics with `IDLE | RUNNING | ERROR` state.
- `runIteration(session, query, webSearchQuery?)` wires settings → `GroupThink`, updates state, and
  notifies listeners. Rejects re-entrant runs on a busy session.

---

## GroupThink Loop — Detailed Spec

When the user triggers an iteration, `groupthink.ts` should:

```
1. iteration = topic.nextIteration()
2. [optional] Web search via Tavily → append to sources.md, keep SearchResult
3. Build research prompt from: query + topic.md + sources.md + (web results if any)
4. Fan out to all enabled LLMs concurrently → write iter_NN_<llm>.md     (phase: initial)
5. Combine all outputs → write iter_NN_groupthink_input.md
6. Send combined input back to all LLMs with the GroupThink system prompt → write
   iter_NN_groupthink_<llm>.md                                            (phase: groupthink)
7. Synthesize the successful GT responses with the synthesis LLM → write iter_NN_summary.md
8. Record costs for every phase to costs.json
9. Return an IterationResult (file paths, responses, summary, errors)
```

**Web grounding is critical.** When web results are present, every prompt (research, groupthink,
synthesis) must instruct the models to treat the live results as authoritative ground truth that
supersedes training data, to cite URLs, and to never label web-sourced events as
“hypothetical/alleged.” Port the exact system prompts and the grounding notice from the Python
`groupthink.py` — they are tuned and should not be casually reworded.

---

## Key Conventions

- **TypeScript strict mode on.** No `any` in `shared/` types. Prefer discriminated unions for SSE
  events and result states.
- **All file I/O via `Deno`/`@std/fs` + `@std/path`** — never hand-concatenate paths.
- **All LLM calls are async and concurrent** — use `Promise.all`; never await models in a loop.
- **Errors never crash a run** — LLM/search errors are captured in the response object.
- **Markdown only** for persistent outputs; `costs.json` is the one structured exception.
- **Keep the on-disk layout identical** to the Python app so existing `topics/` directories load
  unchanged.
- **No secrets in code** — keys come from `config.ts`, which reads the environment.
- **Tests** live in `tests/*.test.ts` and run with `deno test`. Filesystem tests use a temp dir via
  `Deno.makeTempDir()`; LLM/Tavily clients are interface-injected and mocked, so the full suite
  passes with **no real API keys**.

---

## Deno Permissions & Tasks

The server needs an explicit permission set. Define tasks in `deno.json`:

```jsonc
{
  "tasks": {
    "server": "deno run --allow-net --allow-read --allow-write --allow-env --env-file server/main.ts",
    "dev:server": "deno run --watch --allow-net --allow-read --allow-write --allow-env --env-file server/main.ts",
    "test": "deno test --allow-read --allow-write --allow-env",
    "fmt": "deno fmt",
    "lint": "deno lint",
    "web": "cd web && npm run dev",
    "web:build": "cd web && npm run build"
  },
  "imports": {
    "@std/path": "jsr:@std/path@^1",
    "@std/fs": "jsr:@std/fs@^1",
    "hono": "jsr:@hono/hono@^4"
  }
}
```

> Scope permissions down later (e.g. `--allow-read=./topics,./.env`) once paths settle. LLM SDKs
> also need `--allow-net` to their provider domains and may read env at import.

---

## Build Plan (phased, mirrors the original)

### Phase 1 — Core logic, no UI ✅ target first

`shared/types.ts`, `config.ts`, `topicManager.ts`, `llmRouter.ts` + tests. Goal: create/load topics
and dispatch to LLMs from a script, with a green `deno test` suite that needs no real keys.

### Phase 2 — Orchestration ✅ done

`webSearch.ts`, `groupthink.ts`, `costTracker.ts`, `sessionManager.ts` + tests.

- `WebSearch` calls Tavily over an **injectable** `fetch` (offline-testable); never throws.
- `GroupThink.run()` ports the loop and the tuned grounding prompts verbatim, emits
  `IterationEvent`s via an optional `onEvent` callback, and never throws.
- `CostTracker` persists `<topic>/costs.json`.
- `SessionManager` takes an injected `GroupThinkFactory` (decoupled from settings/keys).
- 39 tests pass with no API keys.

### Phase 3 — Server API ✅ done

`server/app.ts` (DI-friendly `createApp(deps)`), `routes/topics.ts` (CRUD + file reads),
`routes/iterations.ts` (**SSE** run endpoint), `appFactory.ts` (real-client wiring), and `main.ts`
(`deno task serve` / `dev`).

- `GroupThink` now emits `llm_done` the instant **each** model finishes (per-model streaming), not
  once per phase — see `runPhase`.
- SSE bridges the synchronous `onEvent` into the async writer via an ordered queue with
  backpressure; each `IterationEvent` is one SSE frame (`event:` = type, `data:` = JSON).
- `createApp` takes an injected `GroupThinkFactory` + `baseDir`, so route tests run offline with
  fakes. 46 tests pass with no API keys.

### Phase 3 (original outline)

`server/main.ts` + `routes/` (Hono). REST for topics/files, **SSE** for live iteration progress.
Goal: drive a full run over HTTP.

### Phase 4 — React frontend ✅ done

Vite + React 19 app in `web/`:

- `api/client.ts` — typed REST + a fetch-based **SSE parser** (POST-with-body, so not
  `EventSource`).
- `hooks/useIterationStream.ts` — drives one run; per-model results populate the moment each
  `llm_done` SSE event arrives.
- Components: `Sidebar`, `TopicPanel`, `IterationView` (`LiveIterationView` + `PastIterationView`),
  `MarkdownView` (marked), `CostWidget`.
- Dev: `cd web && npm install`, then `npm run dev` (port 5173, proxies `/api` → :8000).
  `npm run build` is type-clean.
- `web/src/types.ts` mirrors `shared/types.ts` (the API contract).

### Phase 5 — Polish ✅ done

- **Settings backend** — `server/core/appSettings.ts` (persisted run settings: per-LLM model
  tier, synthesis model, web-search options; merged over defaults so partial/old files load
  cleanly) and `server/core/keyStore.ts` (read API-key status as booleans, write/merge keys into
  `.env` and apply them live via `Deno.env.set` — secrets are never returned).
- **Settings API** — `server/routes/settings.ts`: `GET /api/settings` (key status, enabled LLMs,
  model tiers, current settings), `PUT /api/settings`, `PUT /api/settings/keys`. Settings/env file
  paths are injectable for isolated tests.
- **Run wiring** — `appFactory.ts` `createGroupThinkFromSettings()` builds a fresh orchestrator per
  run from the persisted settings (selected models + web-search options), so key/setting changes
  take effect without a restart.
- **Frontend** — `SettingsModal.tsx` (API keys, per-model tier picker, synthesis model, web-search
  toggle/options), a `Toasts.tsx` context for success/error notifications, a sidebar gear button,
  and **pending-model placeholders**: the live view now shows a spinner card per enabled model that
  fills in the instant each model finishes.
- **Tests** — `tests/appSettings.test.ts`, `tests/keyStore.test.ts`, `tests/settingsRoute.test.ts`
  (env vars snapshotted/restored to avoid cross-test leakage). 56 backend tests pass; `web` builds
  clean.

---

## Running

```bash
# Backend (Deno)
deno task serve               # serves API on http://localhost:8000 (deno task dev for watch)

# Frontend (React + Vite), in another terminal
cd web && npm install && npm run dev   # serves UI on http://localhost:5173 (proxy /api → :8000)

# Tests
deno task test                # all core tests, no API keys required
```

Copy `.env.example` → `.env` and fill in whichever provider keys you have; the app enables only the
LLMs whose keys are present.
