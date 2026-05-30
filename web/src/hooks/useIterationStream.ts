import { useCallback, useRef, useState } from "react";
import { runIteration } from "../api/client.ts";
import type { LlmName, LlmResponse, Phase, SearchResult } from "../types.ts";

export type LiveStatus = "idle" | "searching" | "initial" | "groupthink" | "synthesizing" | "done";

export interface LiveIteration {
  status: LiveStatus;
  iteration: number | null;
  search: SearchResult | null;
  initial: Partial<Record<LlmName, LlmResponse>>;
  groupthink: Partial<Record<LlmName, LlmResponse>>;
  summary: string;
  errors: string[];
}

const EMPTY: LiveIteration = {
  status: "idle",
  iteration: null,
  search: null,
  initial: {},
  groupthink: {},
  summary: "",
  errors: [],
};

/**
 * Drives a single GroupThink run and exposes the incrementally-built state.
 * Per-model results land in `initial` / `groupthink` the moment each SSE
 * `llm_done` event arrives.
 */
export function useIterationStream() {
  const [live, setLive] = useState<LiveIteration>(EMPTY);
  const [running, setRunning] = useState(false);
  const phaseRef = useRef<Phase>("initial");

  const start = useCallback(async (slug: string, query: string, webSearchQuery?: string) => {
    setRunning(true);
    setLive({ ...EMPTY, status: "initial" });
    phaseRef.current = "initial";
    try {
      await runIteration(slug, { query, webSearchQuery }, (event) => {
        setLive((prev) => {
          switch (event.type) {
            case "iteration_started":
              return { ...prev, iteration: event.iteration };
            case "search_started":
              return { ...prev, status: "searching" };
            case "search_done":
              return { ...prev, search: event.result };
            case "phase_started":
              phaseRef.current = event.phase;
              return {
                ...prev,
                status: event.phase === "groupthink" ? "groupthink" : "initial",
              };
            case "llm_done": {
              const key = event.phase === "groupthink" ? "groupthink" : "initial";
              return {
                ...prev,
                [key]: { ...prev[key], [event.response.llm]: event.response },
              };
            }
            case "summary_done":
              return { ...prev, status: "synthesizing", summary: event.summary };
            case "iteration_done":
              return { ...prev, status: "done", errors: event.result.errors };
            case "error":
              return { ...prev, errors: [...prev.errors, event.message] };
            default:
              return prev;
          }
        });
      });
    } catch (err) {
      setLive((prev) => ({
        ...prev,
        status: "done",
        errors: [...prev.errors, err instanceof Error ? err.message : String(err)],
      }));
    } finally {
      setRunning(false);
    }
  }, []);

  const reset = useCallback(() => setLive(EMPTY), []);

  return { live, running, start, reset };
}
