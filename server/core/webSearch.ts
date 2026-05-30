/**
 * webSearch.ts — Tavily web search integration over plain fetch.
 *
 * Returns structured SearchResult objects (never throws — failures land in
 * `error`) and can append discovered URLs to a topic's sources.md.
 *
 * The fetch implementation is injectable so tests run fully offline.
 */

import type { SearchResult, SearchSource } from "../../shared/types.ts";
import { tavilyApiKey } from "../config.ts";
import type { TopicManager } from "./topicManager.ts";

const TAVILY_ENDPOINT = "https://api.tavily.com/search";

// Character limits for content snippets rendered into the research prompt.
const SNIPPET_CHARS = 500; // brief mode
const FULL_CONTENT_CHARS = 3_000; // full-content mode (per source)

type FetchFn = typeof fetch;

interface TavilyRawResult {
  title?: string;
  url?: string;
  score?: number;
  content?: string;
  raw_content?: string | null;
}

/** Render a SearchResult as Markdown for prompts and sources. */
export function searchResultToMarkdown(result: SearchResult): string {
  const lines = [`## Web Search: ${result.query}\n`];
  if (!result.ok) return `${lines[0]}\n**ERROR:** ${result.error}\n`;
  if (result.answer) lines.push(`### Summary\n\n${result.answer}\n`);
  lines.push("### Sources\n");
  const limit = result.fullContent ? FULL_CONTENT_CHARS : SNIPPET_CHARS;
  for (const s of result.sources) {
    const excerpt = s.content.slice(0, limit).replace(/\n/g, " ");
    lines.push(`- **[${s.title}](${s.url})** (relevance: ${s.score.toFixed(2)})\n  ${excerpt}\n`);
  }
  return lines.join("\n");
}

export class WebSearch {
  private apiKey: string;
  private fetchFn: FetchFn;

  constructor(opts: { apiKey?: string; fetchFn?: FetchFn } = {}) {
    this.apiKey = opts.apiKey ?? tavilyApiKey();
    if (!this.apiKey) throw new Error("TAVILY_API_KEY is not set — web search is disabled.");
    this.fetchFn = opts.fetchFn ?? fetch;
  }

  /** Run a Tavily search. Never throws — errors are captured in SearchResult.error. */
  async search(
    query: string,
    opts: {
      maxResults?: number;
      includeAnswer?: boolean;
      searchDepth?: "basic" | "advanced";
      fullContent?: boolean;
    } = {},
  ): Promise<SearchResult> {
    const fullContent = opts.fullContent ?? false;
    try {
      const resp = await this.fetchFn(TAVILY_ENDPOINT, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          api_key: this.apiKey,
          query,
          max_results: opts.maxResults ?? 5,
          include_answer: opts.includeAnswer ?? true,
          search_depth: opts.searchDepth ?? "advanced",
          include_raw_content: fullContent,
        }),
      });
      if (!resp.ok) {
        throw new Error(`Tavily returned HTTP ${resp.status}`);
      }
      const data = await resp.json() as { answer?: string | null; results?: TavilyRawResult[] };
      const sources: SearchSource[] = (data.results ?? []).map((r) => ({
        title: r.title ?? "Untitled",
        url: r.url ?? "",
        score: r.score ?? 0,
        content: r.raw_content || r.content || "",
      }));
      return {
        query,
        answer: data.answer ?? null,
        sources,
        fullContent,
        error: null,
        ok: true,
      };
    } catch (err) {
      return {
        query,
        answer: null,
        sources: [],
        fullContent,
        error: err instanceof Error ? err.message : String(err),
        ok: false,
      };
    }
  }

  /** Run a search and append discovered URLs to the topic's sources.md. */
  async searchAndSave(
    query: string,
    topic: TopicManager,
    opts: { maxResults?: number; fullContent?: boolean } = {},
  ): Promise<SearchResult> {
    const result = await this.search(query, {
      maxResults: opts.maxResults,
      includeAnswer: true,
      fullContent: opts.fullContent,
    });
    if (result.ok) {
      const ts = new Date().toISOString().slice(0, 16).replace("T", " ");
      let note = `[${ts}] Web search: "${query}"`;
      if (result.answer) note += ` — ${result.answer.slice(0, 120)}`;
      for (const s of result.sources) {
        if (s.url) await topic.appendSource(s.url, note);
      }
    }
    return result;
  }
}
