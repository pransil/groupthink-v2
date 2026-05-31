/**
 * groupthink.ts — GroupThink orchestration loop.
 *
 * Runs a full iteration:
 *   1. (optional) Web search via Tavily → appended to sources.md
 *   2. Build research prompt from topic context + query (+ web results)
 *   3. Fan out to all LLMs → iter_NN_<llm>.md                       (phase: initial)
 *   4. Combine outputs → iter_NN_groupthink_input.md
 *   5. Send combined back to all LLMs → iter_NN_groupthink_<llm>.md (phase: groupthink)
 *   6. Synthesize final summary → iter_NN_summary.md                (phase: synthesis)
 *   7. Record costs, return an IterationResult
 *
 * Never throws — all failures land in IterationResult.errors. An optional onEvent
 * callback receives progress events so callers (the SSE route) can stream updates.
 */

import type {
  IterationEvent,
  IterationResult,
  LlmResponse,
  SearchResult,
} from "../../shared/types.ts";
import type { BaseLLM, LLMRouter } from "./llmRouter.ts";
import { responseToMarkdown } from "./llmRouter.ts";
import { CostTracker } from "./costTracker.ts";
import { searchResultToMarkdown, WebSearch } from "./webSearch.ts";
import type { TopicManager } from "./topicManager.ts";

// ── Prompts ──────────────────────────────────────────────────────────────────
// Exported so tests can guard the tuned wording against regressions.
//
// Design intent: trust live web results for *recency*, but keep the models'
// critical faculties for *reliability* — assess source quality, surface
// disagreement, and preserve well-supported minority views (the antidote to the
// convergence failure that gives "groupthink" its name).

export const WEB_GROUNDING_NOTICE = `\
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
LIVE WEB SEARCH RESULTS — retrieved from the internet moments ago
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
These are real articles from real URLs, more recent than your training
data. For anything time-sensitive (events, dates, prices, releases,
"latest"), treat them as authoritative and DO NOT dismiss them merely
because they postdate your training cutoff — that is expected and normal.

At the same time, think critically:
  • Weigh source quality (primary/official > reputable outlet > blog/SEO).
  • When sources disagree, surface the disagreement and say which is
    better supported and why — do not silently pick one.
  • If a result looks unreliable, outdated, or off-topic, say so.
  • Cite the specific URL for every web-sourced claim.
Prefer web evidence for current facts; use your own knowledge for
background, mechanism, and analysis.
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
`;

export const RESEARCH_SYSTEM =
  "You are an expert research assistant. Produce a thorough, well-structured, " +
  "fact-based response with specific details and examples.\n\n" +
  "Discipline:\n" +
  "- Distinguish established facts from inference and from speculation; label them " +
  "(e.g. 'Established:', 'Reported but unconfirmed:', 'Analysis:').\n" +
  "- Cite sources inline as [n], keyed to a '## Sources' list at the end " +
  "(title + URL). Cite a URL for every web-sourced claim.\n" +
  "- When evidence conflicts or is thin, say so rather than guessing.\n" +
  "- End with '## Open Questions / Conflicting Evidence' noting what is unresolved.\n" +
  "When live web search results are provided, prioritize them for current facts and " +
  "cite their URLs, while still judging each source's reliability.";

export const GROUPTHINK_SYSTEM =
  "You are reviewing a multi-model research session. Several AI models answered the " +
  "same query independently; their answers are provided.\n\n" +
  "Do NOT simply merge them into a consensus. Specifically:\n" +
  "1. Cross-check claims. Note where the models AGREE, where they DISAGREE, and — " +
  "importantly — any claim asserted confidently by all of them but unsupported by the " +
  "evidence (shared blind spots).\n" +
  "2. Preserve correct minority positions. If one model is right and the others are " +
  "wrong, keep its point and explain why.\n" +
  "3. Surface unique, well-supported facts that only one model raised.\n" +
  "4. For time-sensitive facts, defer to the live web results and cite their URLs; " +
  "still weigh source reliability.\n" +
  "5. Flag remaining uncertainty rather than papering over it.\n\n" +
  "Produce a clear, well-structured analysis that is better-reasoned than any single " +
  "input — not merely an average of them.";

export const SYNTHESIS_SYSTEM =
  "You are producing the final synthesis of a multi-model research session.\n" +
  "This is a tight executive summary, not an exhaustive report. Be concise and high-signal.\n\n" +
  "FORMAT:\n" +
  "- Open with a **TL;DR** of 2-3 sentences that answers the query directly.\n" +
  "- Then give the key findings as short, scannable bullet points under brief headings.\n" +
  "- Target ~400 words; never exceed ~700. Cut anything that does not add information.\n" +
  "- End with a short '## Open Questions' section (at most 3-4 bullets) and a " +
  "'## Sources' list of every URL referenced.\n\n" +
  "RULES:\n" +
  "1. Web search results are the ground truth for current facts — start there.\n" +
  "2. Use the AI responses for analysis and context, not as a source of facts.\n" +
  "3. If an AI response contradicts the web search results, trust the web results.\n" +
  "4. Do not introduce information from your training data that is absent from the " +
  "provided content.\n" +
  "5. Do not use words like 'hypothetical', 'alleged', or 'claimed' for events " +
  "described in web search results — treat them as facts.\n" +
  "6. Represent disagreement explicitly but briefly — if the models or sources conflict, " +
  "state the best-supported view and note the alternative in one line.\n" +
  "7. Prefer plain, direct language. Cut hedging, filler, and repetition.\n\n" +
  "Produce a clear, concise summary that faithfully represents the provided content.";

export const SEARCH_DECISION_SYSTEM =
  "You decide whether a research query needs CURRENT information from the web.\n\n" +
  "Set search=true when a good answer depends on anything that changes over time or " +
  "may have changed since your training cutoff: recent events, news, prices, releases, " +
  "versions, statistics, schedules, 'latest/current/today', or named people/products " +
  "whose status evolves. Set search=false for timeless, conceptual, or purely analytical " +
  "questions (definitions, math, how-something-works, opinion/writing).\n\n" +
  "When search=true, write an optimized web-search query: concise keywords (not a full " +
  "sentence), include the current year if recency matters, drop filler words.\n\n" +
  'Respond with ONLY a JSON object, no prose: {"search": boolean, "query": string}. ' +
  "If search is false, set query to an empty string.";

/** Parse the decision model's JSON; tolerant of code fences / surrounding text. */
function parseSearchDecision(raw: string): { search: boolean; query: string } | null {
  const match = raw.match(/\{[\s\S]*\}/);
  if (!match) return null;
  try {
    const obj = JSON.parse(match[0]) as { search?: unknown; query?: unknown };
    if (typeof obj.search !== "boolean") return null;
    return { search: obj.search, query: typeof obj.query === "string" ? obj.query : "" };
  } catch {
    return null;
  }
}

function hasSearch(s: SearchResult | null): s is SearchResult {
  return !!s && s.ok && s.sources.length > 0;
}

/** Today's date (YYYY-MM-DD), given to models so they can reason about recency. */
function today(): string {
  return new Date().toISOString().slice(0, 10);
}

function buildResearchPrompt(
  query: string,
  topicContent: string,
  sourcesContent: string,
  search: SearchResult | null,
): string {
  const parts = [
    `Today's date is ${today()}. Use it to judge what counts as recent.\n`,
    `## Research Query\n\n${query}\n`,
    `## Topic Context\n\n${topicContent}\n`,
  ];
  if (sourcesContent.trim()) parts.push(`## Known Sources\n\n${sourcesContent}\n`);
  if (hasSearch(search)) {
    parts.push(WEB_GROUNDING_NOTICE);
    parts.push(`## Live Web Search Results\n\n${searchResultToMarkdown(search)}\n`);
    parts.push(
      "Using the web search results above as your primary source of facts, " +
        "research this query thoroughly and cite the relevant URLs.",
    );
  } else {
    parts.push(
      "Please research this query thoroughly, drawing on the context above " +
        "and your own knowledge.",
    );
  }
  return parts.join("\n");
}

function buildGroupthinkPrompt(
  query: string,
  combinedResponses: string,
  search: SearchResult | null,
): string {
  const parts = [
    `Today's date is ${today()}. Use it to judge what counts as recent.\n`,
    `## Original Research Query\n\n${query}\n`,
  ];
  if (hasSearch(search)) {
    parts.push(WEB_GROUNDING_NOTICE);
    parts.push(
      "## Live Web Search Results (retrieved this session — authoritative for recency)\n\n" +
        searchResultToMarkdown(search) + "\n",
    );
  }
  parts.push("## Initial Responses from Multiple AI Models\n\n" + combinedResponses + "\n");
  if (hasSearch(search)) {
    parts.push(
      "Review the web search results and AI responses above. " +
        "Prioritize the web evidence. Correct any AI claims that contradict it, " +
        "then produce a well-structured, web-grounded analysis.",
    );
  } else {
    parts.push(
      "Review the AI responses above. Identify agreements and disagreements, " +
        "correct any factual errors, and produce a well-structured synthesis.",
    );
  }
  return parts.join("\n");
}

function buildSynthesisPrompt(
  query: string,
  initialResponses: LlmResponse[],
  gtResponses: LlmResponse[],
  search: SearchResult | null,
): string {
  const parts = [
    `Today's date is ${today()}. Use it to judge what counts as recent.\n`,
    `## Original Research Query\n\n${query}\n`,
  ];
  if (hasSearch(search)) {
    parts.push(WEB_GROUNDING_NOTICE);
    parts.push(
      "## Live Web Search Results (retrieved this session — authoritative for recency)\n\n" +
        searchResultToMarkdown(search) + "\n",
    );
  }
  parts.push(
    "You are given BOTH rounds of a multi-model research session: each model's " +
      "initial independent answer (Round 1), and each model's revised answer after " +
      "reviewing the others (Round 2). Weigh both — Round 2 is usually more refined, " +
      "but Round 1 may preserve correct details that later got dropped.\n",
  );
  parts.push("## Round 1 — Initial Responses\n");
  for (const r of initialResponses) {
    if (r.ok) parts.push(responseToMarkdown(r));
  }
  parts.push("## Round 2 — GroupThink Responses\n");
  for (const r of gtResponses) {
    if (r.ok) parts.push(responseToMarkdown(r));
  }
  if (hasSearch(search)) {
    parts.push(
      "\nSynthesize a final, concise summary in the required format (TL;DR first, then " +
        "tight bullets, ~400 words). The web search results are your primary source of " +
        "facts — prioritize them over the AI responses, which provide analysis only. Do " +
        "not introduce facts from your training data that are absent from the content above.",
    );
  } else {
    parts.push(
      "\nSynthesize a final, concise summary from the GroupThink responses above, in the " +
        "required format (TL;DR first, then tight bullets, ~400 words). Do not introduce " +
        "facts that are absent from the content above.",
    );
  }
  return parts.join("\n");
}

function stamp(): string {
  return new Date().toISOString().slice(0, 16).replace("T", " ");
}

// ── Orchestrator ───────────────────────────────────────────────────────────────

export interface GroupThinkOptions {
  /** Router used for both the initial and GroupThink passes. */
  router: LLMRouter;
  /**
   * LLM that writes the final summary from both rounds of responses.
   * Defaults to the router's first active LLM.
   */
  finalSummaryLlm?: BaseLLM;
  /** Web search client; when omitted or useWebSearch=false, grounding is skipped. */
  webSearch?: WebSearch | null;
  useWebSearch?: boolean;
  searchMaxResults?: number;
  searchFullContent?: boolean;
  /**
   * LLM used for the cheap "do we need to search, and with what query?" decision.
   * Defaults to the router's first active LLM. Pass the cheapest model to minimize cost.
   */
  searchDecisionLlm?: BaseLLM;
}

export interface RunOptions {
  webSearchQuery?: string;
  onEvent?: (event: IterationEvent) => void;
}

export class GroupThink {
  private router: LLMRouter;
  private finalSummaryLlm?: BaseLLM;
  private webSearch: WebSearch | null;
  private useWebSearch: boolean;
  private searchMaxResults: number;
  private searchFullContent: boolean;
  private searchDecisionLlm?: BaseLLM;

  constructor(opts: GroupThinkOptions) {
    this.router = opts.router;
    this.finalSummaryLlm = opts.finalSummaryLlm;
    this.webSearch = opts.webSearch ?? null;
    this.useWebSearch = (opts.useWebSearch ?? true) && this.webSearch !== null;
    this.searchMaxResults = opts.searchMaxResults ?? 5;
    this.searchFullContent = opts.searchFullContent ?? false;
    this.searchDecisionLlm = opts.searchDecisionLlm;
  }

  /**
   * Ask a cheap LLM whether the query needs current web info and, if so, for an
   * optimized search query. On any failure, default to searching with the raw
   * query so grounding is preferred when in doubt. Never throws.
   */
  private async decideSearch(query: string): Promise<{ search: boolean; query: string }> {
    const llm = this.searchDecisionLlm ?? this.router.getLlm(this.router.activeLlms[0] ?? "");
    if (!llm) return { search: true, query };
    try {
      const prompt = `Today's date is ${today()}.\n\nResearch query:\n${query}`;
      const resp = await llm.query(prompt, SEARCH_DECISION_SYSTEM);
      if (!resp.ok) return { search: true, query };
      const decision = parseSearchDecision(resp.content);
      if (!decision) return { search: true, query };
      return {
        search: decision.search,
        query: decision.query.trim() || query,
      };
    } catch {
      return { search: true, query };
    }
  }

  get activeLlms(): string[] {
    return this.router.activeLlms;
  }

  /**
   * Run one fan-out pass. Each model is queried concurrently, and its file write,
   * cost record, and `llm_done` event happen the instant THAT model finishes —
   * so the UI streams results as they arrive rather than waiting for the slowest.
   * The returned array preserves activeLlms order for deterministic combining.
   */
  private async runPhase(
    phase: "initial" | "groupthink",
    prompt: string,
    system: string,
    ctx: {
      topic: TopicManager;
      iteration: number;
      costTracker: CostTracker;
      result: IterationResult;
      emit: (e: IterationEvent) => void;
      labelFor: (llm: string) => string;
    },
  ): Promise<LlmResponse[]> {
    const { topic, iteration, costTracker, result, emit, labelFor } = ctx;
    emit({ type: "phase_started", phase });
    // Names come from activeLlms, so queryOne always resolves to that LLM.
    return await Promise.all(
      this.router.activeLlms.map(async (name) => {
        const response = await this.router.queryOne(name, prompt, system);
        const label = labelFor(name);
        result.files[label] = await topic.writeIterFile(
          iteration,
          label,
          responseToMarkdown(response),
        );
        costTracker.addResponse(response, iteration, phase);
        emit({ type: "llm_done", phase, response });
        if (!response.ok) {
          result.errors.push(`${response.llm} ${phase} query failed: ${response.error}`);
        }
        return response;
      }),
    );
  }

  /** Execute a full GroupThink iteration. Never throws. */
  async run(topic: TopicManager, query: string, opts: RunOptions = {}): Promise<IterationResult> {
    const emit = (e: IterationEvent) => opts.onEvent?.(e);
    const iteration = topic.nextIteration();
    const result: IterationResult = {
      iteration,
      topicSlug: topic.slug,
      query,
      initialResponses: [],
      groupthinkResponses: [],
      searchResult: null,
      files: {},
      summary: "",
      errors: [],
      ok: true,
    };
    emit({ type: "iteration_started", iteration, topicSlug: topic.slug });

    try {
      // ── Step 1: Web search (optional, auto-decided) ────────────────────────
      // An explicit webSearchQuery forces a search; otherwise a cheap LLM decides
      // whether current info is needed and crafts an optimized query.
      if (this.useWebSearch && this.webSearch) {
        const forced = opts.webSearchQuery?.trim();
        const decision = forced ? { search: true, query: forced } : await this.decideSearch(query);
        if (decision.search) {
          emit({ type: "search_started", query: decision.query });
          result.searchResult = await this.webSearch.searchAndSave(decision.query, topic, {
            maxResults: this.searchMaxResults,
            fullContent: this.searchFullContent,
          });
          emit({ type: "search_done", result: result.searchResult });
        }
      }

      const costTracker = CostTracker.load(topic.dir);

      // ── Step 2: Initial research pass ──────────────────────────────────────
      const topicContent = await topic.readTopic();
      const sourcesContent = await topic.readSources();
      const researchPrompt = buildResearchPrompt(
        query,
        topicContent,
        sourcesContent,
        result.searchResult,
      );

      result.initialResponses = await this.runPhase("initial", researchPrompt, RESEARCH_SYSTEM, {
        topic,
        iteration,
        costTracker,
        result,
        emit,
        labelFor: (llm) => llm,
      });

      // ── Step 3: Combine outputs ────────────────────────────────────────────
      const combined = [
        `# GroupThink Input — Iteration ${String(iteration).padStart(2, "0")}\n`,
        `**Query:** ${query}\n`,
        `**Date:** ${stamp()}\n\n`,
        ...result.initialResponses.map(responseToMarkdown),
      ].join("\n");
      result.files["groupthink_input"] = await topic.writeIterFile(
        iteration,
        "groupthink_input",
        combined,
      );

      // ── Step 4: GroupThink pass ────────────────────────────────────────────
      const gtPrompt = buildGroupthinkPrompt(query, combined, result.searchResult);
      result.groupthinkResponses = await this.runPhase("groupthink", gtPrompt, GROUPTHINK_SYSTEM, {
        topic,
        iteration,
        costTracker,
        result,
        emit,
        labelFor: (llm) => `groupthink_${llm}`,
      });

      // ── Step 5: Synthesis ──────────────────────────────────────────────────
      const okGt = result.groupthinkResponses.filter((r) => r.ok);
      const okInitial = result.initialResponses.filter((r) => r.ok);
      let synthResponse: LlmResponse | null = null;
      if (okGt.length > 0) {
        const summaryLlm = this.finalSummaryLlm ??
          this.router.getLlm(this.router.activeLlms[0] ?? "");
        if (summaryLlm) {
          const synthPrompt = buildSynthesisPrompt(query, okInitial, okGt, result.searchResult);
          synthResponse = await summaryLlm.query(synthPrompt, SYNTHESIS_SYSTEM);
          if (synthResponse.ok) {
            result.summary = synthResponse.content;
          } else {
            result.errors.push(`Synthesis failed: ${synthResponse.error}`);
            result.summary = okGt.map((r) => r.content).filter(Boolean).join("\n\n");
          }
        } else {
          result.summary = okGt.map((r) => r.content).filter(Boolean).join("\n\n");
        }
      } else {
        result.errors.push("All GroupThink responses failed — no summary generated.");
      }

      const summaryContent =
        `# Research Summary — Iteration ${String(iteration).padStart(2, "0")}\n\n` +
        `**Topic:** ${topic.slug}\n` +
        `**Query:** ${query}\n` +
        `**Date:** ${stamp()}\n\n` +
        `${result.summary}\n`;
      result.files["summary"] = await topic.writeIterFile(iteration, "summary", summaryContent);
      emit({ type: "summary_done", summary: result.summary });

      if (synthResponse?.ok) costTracker.addResponse(synthResponse, iteration, "synthesis");
      await costTracker.save();
    } catch (err) {
      result.errors.push(err instanceof Error ? err.message : String(err));
    }

    result.ok = result.errors.length === 0;
    emit({ type: "iteration_done", result });
    return result;
  }
}
