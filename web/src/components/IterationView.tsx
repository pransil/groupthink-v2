import type { LlmName, LlmResponse } from "../types.ts";
import type { LiveIteration } from "../hooks/useIterationStream.ts";
import { MarkdownView } from "./MarkdownView.tsx";

function money(usd: number): string {
  return usd < 0.01 && usd > 0 ? "<$0.01" : `$${usd.toFixed(3)}`;
}

function LlmCard({ llm, response }: { llm: string; response: LlmResponse }) {
  return (
    <article className={`llm-card ${response.ok ? "" : "card-error"}`}>
      <header>
        <span className={`badge llm-${llm}`}>{llm}</span>
        <span className="card-model">{response.model}</span>
        <span className="card-stats">
          {response.elapsed.toFixed(1)}s · {money(response.costUsd)}
        </span>
      </header>
      {response.ok
        ? <MarkdownView content={response.content} />
        : <div className="error">{response.error}</div>}
    </article>
  );
}

function PlainCard({ title, content }: { title: string; content: string }) {
  return (
    <article className="llm-card">
      <header>
        <span className="badge">{title}</span>
      </header>
      <MarkdownView content={content} />
    </article>
  );
}

function PendingCard({ llm }: { llm: string }) {
  return (
    <article className="llm-card pending">
      <header>
        <span className={`badge llm-${llm}`}>{llm}</span>
        <span className="card-stats">waiting…</span>
      </header>
      <div className="pending-body"><span className="spinner" /> thinking…</div>
    </article>
  );
}

/** Render one phase's grid: a card per enabled model, pending until its result lands. */
function PhaseGrid(
  { enabled, responses, showPending }: {
    enabled: LlmName[];
    responses: Partial<Record<LlmName, LlmResponse>>;
    showPending: boolean;
  },
) {
  const order = enabled.length > 0 ? enabled : (Object.keys(responses) as LlmName[]);
  return (
    <div className="card-grid">
      {order.map((llm) => {
        const r = responses[llm];
        if (r) return <LlmCard key={llm} llm={llm} response={r} />;
        return showPending ? <PendingCard key={llm} llm={llm} /> : null;
      })}
    </div>
  );
}

const STATUS_LABEL: Record<LiveIteration["status"], string> = {
  idle: "",
  searching: "Searching the web…",
  initial: "Researching across models…",
  groupthink: "Cross-examining (GroupThink pass)…",
  synthesizing: "Synthesizing final summary…",
  done: "Done",
};

export function LiveIterationView(
  { live, enabledLlms }: { live: LiveIteration; enabledLlms: LlmName[] },
) {
  const inProgress = live.status !== "done" && live.status !== "idle";
  const initialCount = Object.keys(live.initial).length;
  const gtCount = Object.keys(live.groupthink).length;
  const gtPhaseReached = live.status === "groupthink" || live.status === "synthesizing" ||
    live.status === "done";

  return (
    <div className="iteration">
      {inProgress && (
        <div className="status-banner">
          <span className="spinner" /> {STATUS_LABEL[live.status]}
        </div>
      )}

      {live.errors.length > 0 && (
        <div className="error">{live.errors.join(" · ")}</div>
      )}

      {live.search?.ok && (
        <section>
          <h3>Web Search</h3>
          {live.search.answer && <p className="search-answer">{live.search.answer}</p>}
          <ul className="source-list">
            {live.search.sources.map((s) => (
              <li key={s.url}>
                <a href={s.url} target="_blank" rel="noreferrer">{s.title}</a>
              </li>
            ))}
          </ul>
        </section>
      )}

      {live.summary && (
        <section>
          <h3>Final Summary</h3>
          <article className="llm-card summary-card">
            <MarkdownView content={live.summary} />
          </article>
        </section>
      )}

      {(initialCount > 0 || inProgress) && (
        <section>
          <h3>Initial Responses</h3>
          <PhaseGrid enabled={enabledLlms} responses={live.initial} showPending={inProgress} />
        </section>
      )}

      {(gtCount > 0 || gtPhaseReached) && (
        <section>
          <h3>GroupThink Responses</h3>
          <PhaseGrid
            enabled={enabledLlms}
            responses={live.groupthink}
            showPending={live.status === "groupthink"}
          />
        </section>
      )}
    </div>
  );
}

export function PastIterationView({ files }: { files: Record<string, string> }) {
  const labels = Object.keys(files);
  const initial = labels.filter((l) => !l.startsWith("groupthink") && l !== "summary");
  const groupthink = labels.filter((l) => l.startsWith("groupthink_") && l !== "groupthink_input");

  return (
    <div className="iteration">
      {files.summary && (
        <section>
          <h3>Final Summary</h3>
          <article className="llm-card summary-card">
            <MarkdownView content={files.summary} />
          </article>
        </section>
      )}
      {initial.length > 0 && (
        <section>
          <h3>Initial Responses</h3>
          <div className="card-grid">
            {initial.map((l) => <PlainCard key={l} title={l} content={files[l]} />)}
          </div>
        </section>
      )}
      {groupthink.length > 0 && (
        <section>
          <h3>GroupThink Responses</h3>
          <div className="card-grid">
            {groupthink.map((l) => (
              <PlainCard key={l} title={l.replace("groupthink_", "")} content={files[l]} />
            ))}
          </div>
        </section>
      )}
    </div>
  );
}
