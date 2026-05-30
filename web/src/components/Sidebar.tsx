import { useState } from "react";
import type { TopicSummary } from "../types.ts";

interface Props {
  topics: TopicSummary[];
  selected: string | null;
  onSelect: (slug: string) => void;
  onCreate: (name: string) => Promise<void>;
  onOpenSettings: () => void;
}

export function Sidebar({ topics, selected, onSelect, onCreate, onOpenSettings }: Props) {
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!name.trim()) return;
    setBusy(true);
    setError("");
    try {
      await onCreate(name.trim());
      setName("");
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <aside className="sidebar">
      <div className="brand">
        <span className="brand-title"><span className="brand-dot" /> Groupthink</span>
        <button className="icon-btn" title="Settings" onClick={onOpenSettings}>⚙</button>
      </div>

      <form className="new-topic" onSubmit={submit}>
        <input
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="New topic name…"
          disabled={busy}
        />
        <button type="submit" disabled={busy || !name.trim()}>+</button>
      </form>
      {error && <div className="error small">{error}</div>}

      <nav className="topic-list">
        {topics.length === 0 && <div className="muted small">No topics yet.</div>}
        {topics.map((t) => (
          <button
            key={t.slug}
            className={`topic-item ${t.slug === selected ? "active" : ""}`}
            onClick={() => onSelect(t.slug)}
          >
            <span className="topic-name">{t.name}</span>
            <span className="topic-meta">
              {t.currentIteration > 0 ? `iter ${t.currentIteration}` : "new"}
            </span>
          </button>
        ))}
      </nav>
    </aside>
  );
}
