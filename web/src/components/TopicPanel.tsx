import { useEffect, useState } from "react";
import type { LlmName, TopicDetail } from "../types.ts";
import { getIteration } from "../api/client.ts";
import { useIterationStream } from "../hooks/useIterationStream.ts";
import { CostWidget } from "./CostWidget.tsx";
import { MarkdownView } from "./MarkdownView.tsx";
import { LiveIterationView, PastIterationView } from "./IterationView.tsx";

interface Props {
  detail: TopicDetail;
  enabledLlms: LlmName[];
  onRunComplete: () => void;
}

export function TopicPanel({ detail, enabledLlms, onRunComplete }: Props) {
  const { live, running, start } = useIterationStream();
  const [query, setQuery] = useState("");
  const [showTopic, setShowTopic] = useState(false);
  const [pastN, setPastN] = useState<number | null>(null);
  const [pastFiles, setPastFiles] = useState<Record<string, string>>({});

  // When a run finishes, refresh the parent (cost + iteration list).
  useEffect(() => {
    if (live.status === "done") onRunComplete();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [live.status]);

  async function loadPast(n: number) {
    setPastN(n);
    const { files } = await getIteration(detail.slug, n);
    setPastFiles(files);
  }

  async function run(e: React.FormEvent) {
    e.preventDefault();
    if (!query.trim() || running) return;
    setPastN(null);
    await start(detail.slug, query.trim());
  }

  const showingLive = live.status !== "idle";

  return (
    <main className="panel">
      <header className="panel-header">
        <div>
          <h2>{detail.name}</h2>
          <span className="muted small">{detail.slug}</span>
        </div>
        <CostWidget total={detail.totalCostUsd} byLlm={detail.costByLlm} />
      </header>

      <div className="topic-toggle">
        <button className="link" onClick={() => setShowTopic((v) => !v)}>
          {showTopic ? "▾ Hide topic definition" : "▸ Show topic definition"}
        </button>
      </div>
      {showTopic && (
        <div className="topic-md">
          <MarkdownView content={detail.topic} />
        </div>
      )}

      <form className="run-form" onSubmit={run}>
        <textarea
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Ask a research question — it will be sent to every enabled model…"
          rows={3}
          disabled={running}
        />
        <button type="submit" disabled={running || !query.trim()}>
          {running ? "Running…" : "Run GroupThink"}
        </button>
      </form>

      {detail.iterations.length > 0 && (
        <div className="iteration-tabs">
          <span className="muted small">Past iterations:</span>
          {detail.iterations.map((n) => (
            <button
              key={n}
              className={`chip ${pastN === n && !showingLive ? "active" : ""}`}
              onClick={() => loadPast(n)}
            >
              {n}
            </button>
          ))}
        </div>
      )}

      {showingLive
        ? <LiveIterationView live={live} enabledLlms={enabledLlms} />
        : pastN !== null
        ? <PastIterationView files={pastFiles} />
        : <div className="empty">Run a query, or pick a past iteration above.</div>}
    </main>
  );
}
