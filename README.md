# Groupthink

A desktop research assistant that asks **several LLMs the same question at once**, has them
**critique and improve each other's answers** (the "GroupThink" round), then **synthesizes a single
best summary** — saving every step as plain Markdown on your disk.

- **Multi-model** — Claude, GPT, Gemini, and DeepSeek, queried concurrently.
- **GroupThink loop** — each model reviews the pooled answers, flags errors, and adds what's
  missing; one model then synthesizes the final summary.
- **Web-grounded** — optional Tavily search injects live sources into the research prompt.
- **Live streaming** — results stream into the UI the instant each model finishes (SSE).
- **Local-first** — all outputs are human-readable `.md` files; costs tracked per topic.

---

## Tech stack

| Layer        | Choice                          | Why                                              |
| ------------ | ------------------------------- | ------------------------------------------------ |
| Language     | TypeScript (strict)             | One language across server + client              |
| Runtime      | Deno 2.x                        | Native TS, secure permissions, `npm:`/`jsr:`     |
| Server       | Hono                            | Tiny, fast, first-class SSE support              |
| Frontend     | React 19 + Vite                 | Modern SPA, fast HMR                             |
| LLM SDKs     | `@anthropic-ai/sdk`, `openai`, `@google/genai` | Official clients (DeepSeek via OpenAI-compat) |
| Web search   | Tavily (REST via `fetch`)       | Built for AI research agents                     |
| Persistence  | Markdown + JSON on local disk   | Portable, inspectable, no database               |

---

## Architecture

The app is split into a **Deno backend** (all LLM dispatch, web search, file I/O, cost tracking)
and a **thin React frontend** that talks to it over HTTP + Server-Sent Events. The two share a
single set of DTOs in `shared/types.ts`.

```mermaid
flowchart TB
    subgraph Browser["Browser — React + Vite SPA"]
        UI["Components<br/>Sidebar · TopicPanel · IterationView · SettingsModal"]
        Hook["useIterationStream<br/>(parses SSE)"]
        Client["api/client.ts<br/>(REST + SSE fetch)"]
        UI --> Hook --> Client
    end

    subgraph Server["Deno server — Hono"]
        App["app.ts (router + CORS)"]
        subgraph Routes
            RT["routes/topics.ts<br/>REST: topics & files"]
            RI["routes/iterations.ts<br/>SSE: /run"]
            RS["routes/settings.ts<br/>settings & keys"]
        end
        App --> RT & RI & RS
    end

    subgraph Core["Core domain (no framework, dependency-injected)"]
        SM["sessionManager"]
        GT["groupthink<br/>(orchestration loop)"]
        LR["llmRouter"]
        WS["webSearch"]
        TM["topicManager"]
        CT["costTracker"]
        AS["appSettings / keyStore"]
    end

    subgraph External["External + disk"]
        Providers["LLM APIs<br/>Claude · GPT · Gemini · DeepSeek"]
        Tavily["Tavily API"]
        FS["topics/&lt;slug&gt;/*.md<br/>costs.json · app_settings.json · .env"]
    end

    Client -- "HTTP /api/*" --> App
    App -. "SSE IterationEvent stream" .-> Client

    RI --> SM --> GT
    RT --> TM & CT
    RS --> AS
    GT --> LR & WS & TM & CT
    LR --> Providers
    WS --> Tavily
    TM --> FS
    CT --> FS
    AS --> FS
```

**Why this shape**

- **Core is framework-free and injectable.** `groupthink`, `llmRouter`, `webSearch`, etc. take
  their dependencies (HTTP `fetch`, LLM clients, base dirs) as constructor args, so the entire
  domain is unit-tested offline with fakes — no API keys, no network. The only module that imports
  the heavy provider SDKs is `core/providerClients.ts`, wired in by `appFactory.ts` for production.
- **The server is a thin adapter.** Routes validate input, translate errors to HTTP status codes,
  and bridge the orchestrator's event callback onto the SSE wire.
- **The client is stateless about research.** It renders whatever events the server streams.

### Module map

```
groupthink-ts/
├── shared/types.ts          # DTOs shared by server + client (the contract)
├── server/
│   ├── main.ts              # entry point: wires real clients, serves Hono app
│   ├── app.ts               # builds the Hono app (CORS + routes) — DI-friendly
│   ├── appFactory.ts        # constructs a production GroupThink from settings
│   ├── config.ts            # env, model tiers, pricing, paths
│   ├── routes/
│   │   ├── topics.ts        # GET/POST topics, GET iteration files
│   │   ├── iterations.ts    # POST /run → SSE stream
│   │   └── settings.ts      # GET/PUT settings, PUT keys
│   └── core/
│       ├── topicManager.ts  # filesystem lifecycle for a topic
│       ├── llmRouter.ts     # concurrent fan-out to LLMs (+ providerClients.ts)
│       ├── webSearch.ts     # Tavily integration
│       ├── groupthink.ts    # the orchestration loop + prompts
│       ├── sessionManager.ts# tracks open topics / running state
│       ├── costTracker.ts   # costs.json per topic
│       ├── appSettings.ts   # persisted run settings (tiers, web search…)
│       └── keyStore.ts      # read/write API keys in .env (status only)
└── web/                     # React + Vite frontend
    └── src/
        ├── api/client.ts          # REST + SSE client
        ├── hooks/useIterationStream.ts
        └── components/            # Sidebar, TopicPanel, IterationView, SettingsModal, …
```

### The GroupThink iteration

A run is a single `POST /api/topics/:slug/run`. The server holds the connection open and streams
[`IterationEvent`](shared/types.ts)s as each step completes; the orchestrator emits `llm_done` the
instant each individual model returns, so the UI fills in per-model cards live rather than waiting
for the slowest model.

```mermaid
sequenceDiagram
    participant UI as React UI
    participant API as Hono /run (SSE)
    participant GT as GroupThink
    participant WS as Tavily
    participant LLMs as LLM Router (Claude/GPT/Gemini/DeepSeek)
    participant FS as Disk (.md)

    UI->>API: POST /run { query }
    API-->>UI: iteration_started

    opt web search enabled
        GT->>WS: search(query)
        WS-->>GT: sources
        GT->>FS: append sources.md
        API-->>UI: search_done
    end

    Note over GT,LLMs: Phase 1 — Initial research (concurrent)
    API-->>UI: phase_started "initial"
    GT->>LLMs: queryAll(research prompt)
    LLMs-->>GT: response (per model, as each finishes)
    GT->>FS: iter_NN_<llm>.md
    API-->>UI: llm_done (streams in live)

    Note over GT,LLMs: Phase 2 — GroupThink critique (concurrent)
    GT->>FS: iter_NN_groupthink_input.md (pooled answers)
    API-->>UI: phase_started "groupthink"
    GT->>LLMs: queryAll(verify + improve + summarize)
    LLMs-->>GT: critique (per model)
    GT->>FS: iter_NN_groupthink_<llm>.md
    API-->>UI: llm_done

    Note over GT,FS: Phase 3 — Synthesis
    GT->>LLMs: synthesize(best summary)
    GT->>FS: iter_NN_summary.md
    API-->>UI: summary_done
    GT->>FS: costs.json (usage for all phases)
    API-->>UI: iteration_done
```

### On-disk layout

Everything a topic produces is plain Markdown you can open in any editor:

```
topics/<topic-slug>/
├── topic.md                       # current topic definition (H1 = display name)
├── topic_v01.md                   # auto-archived prior versions
├── sources.md                     # running list of web sources
├── iter_01_claude.md              # Phase 1: each model's initial answer
├── iter_01_gpt.md
├── iter_01_groupthink_input.md    # Phase 2: pooled answers sent back to models
├── iter_01_groupthink_claude.md   # Phase 2: each model's critique
├── iter_01_summary.md             # Phase 3: synthesized final summary
├── iter_02_…                      # next iteration
└── costs.json                     # token usage + estimated cost per phase
```

---

## API reference

| Method & path                          | Purpose                                                   |
| -------------------------------------- | --------------------------------------------------------- |
| `GET  /api/health`                     | Liveness check                                            |
| `GET  /api/topics`                     | List topics (slug, name, current iteration, total cost)   |
| `POST /api/topics`                     | Create a topic `{ name, description? }`                   |
| `GET  /api/topics/:slug`               | Topic detail: `topic.md`, `sources.md`, iterations, costs |
| `GET  /api/topics/:slug/iterations/:n` | All Markdown files for iteration `n`, keyed by label      |
| `POST /api/topics/:slug/run`           | Run an iteration; **streams `IterationEvent`s as SSE**    |
| `GET  /api/settings`                   | Key status (booleans), enabled LLMs, model tiers, settings|
| `PUT  /api/settings`                   | Update run settings (tiers, synthesis model, web search)  |
| `PUT  /api/settings/keys`              | Set API keys (merged into `.env`, applied live)           |

API keys are **never returned** by the server — only a boolean "is it set?" status.

---

## Getting started

### Prerequisites

- [Deno 2.x](https://deno.com) for the backend
- [Node.js 18+](https://nodejs.org) (npm) for the Vite frontend

### 1. Configure keys

```bash
cp .env.example .env
# Fill in whichever provider keys you have — the app enables only the
# LLMs whose keys are present. You can also set keys later in the UI (⚙).
```

Relevant variables: `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `GEMINI_API_KEY`, `DEEPSEEK_API_KEY`,
`TAVILY_API_KEY`, and optionally `GROUPTHINK_TOPICS_DIR`, `MAX_TOKENS`, `TEMPERATURE`, `PORT`.

### 2. Run the backend (Deno)

```bash
deno task serve     # http://localhost:8000   (use `deno task dev` for watch mode)
```

### 3. Run the frontend (React + Vite) — in another terminal

```bash
cd web
npm install
npm run dev         # http://localhost:5173   (proxies /api → :8000)
```

Open <http://localhost:5173>, click the ⚙ to set keys / pick model tiers, create a topic, and run.

---

## Development

```bash
deno task test      # all backend tests — offline, no API keys required
deno task check     # type-check server + shared + tests
deno task lint      # lint
deno task fmt       # format

cd web && npm run build   # type-check + production build of the SPA
```

Tests use dependency injection and temp directories throughout, so the full suite runs without
network access or API keys.

---

## Design notes & caveats

- **Errors never crash a run.** LLM and search failures are captured into the response/result
  objects (`error` field) and surfaced per-model in the UI, so one provider failing doesn't sink
  the iteration.
- **Cost is an estimate** derived from token counts and a static pricing table in `config.ts`;
  update the table as provider prices change.
- **Markdown is rendered with `marked` without sanitization.** That's acceptable for a local,
  single-user app, but add `DOMPurify` before exposing it to untrusted content.
- **Frontend types mirror `shared/types.ts`** as a hand-kept copy (`web/src/types.ts`) to avoid
  cross-runtime build coupling between Deno and Vite. Keep them in sync when the contract changes.
