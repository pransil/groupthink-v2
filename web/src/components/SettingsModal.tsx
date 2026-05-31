import { useEffect, useState } from "react";
import type { AppSettings, KeyName, LlmName, SettingsSnapshot, Tier } from "../types.ts";
import { getSettings, putKeys, putSettings } from "../api/client.ts";
import { useToast } from "./Toasts.tsx";

const KEY_LABELS: Record<KeyName, string> = {
  anthropic: "Anthropic (Claude)",
  openai: "OpenAI (GPT)",
  gemini: "Google (Gemini)",
  deepseek: "DeepSeek",
  tavily: "Tavily (web search)",
};
const KEY_ORDER: KeyName[] = ["anthropic", "openai", "gemini", "deepseek", "tavily"];
const TIERS: Tier[] = ["high", "medium", "quick"];

interface Props {
  onClose: () => void;
  onChanged: (enabledLlms: LlmName[]) => void;
}

export function SettingsModal({ onClose, onChanged }: Props) {
  const { notify } = useToast();
  const [snap, setSnap] = useState<SettingsSnapshot | null>(null);
  const [draft, setDraft] = useState<AppSettings | null>(null);
  const [keyInputs, setKeyInputs] = useState<Partial<Record<KeyName, string>>>({});
  const [savingKeys, setSavingKeys] = useState(false);
  const [savingSettings, setSavingSettings] = useState(false);

  useEffect(() => {
    getSettings()
      .then((s) => {
        setSnap(s);
        setDraft(s.settings);
      })
      .catch((e) => notify(e instanceof Error ? e.message : String(e), "error"));
  }, [notify]);

  async function saveKeys() {
    const updates = Object.fromEntries(
      Object.entries(keyInputs).filter(([, v]) => v && v.trim()),
    ) as Partial<Record<KeyName, string>>;
    if (Object.keys(updates).length === 0) return notify("No key changes to save.", "info");
    setSavingKeys(true);
    try {
      const res = await putKeys(updates);
      setSnap((s) => (s ? { ...s, keys: res.keys, enabledLlms: res.enabledLlms } : s));
      setKeyInputs({});
      onChanged(res.enabledLlms);
      notify("API keys saved.", "success");
    } catch (e) {
      notify(e instanceof Error ? e.message : String(e), "error");
    } finally {
      setSavingKeys(false);
    }
  }

  async function saveSettings() {
    if (!draft) return;
    setSavingSettings(true);
    try {
      const res = await putSettings(draft);
      setDraft(res.settings);
      onChanged(res.enabledLlms);
      notify("Settings saved.", "success");
    } catch (e) {
      notify(e instanceof Error ? e.message : String(e), "error");
    } finally {
      setSavingSettings(false);
    }
  }

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <header className="modal-header">
          <h2>Settings</h2>
          <button className="link" onClick={onClose}>✕</button>
        </header>

        {!snap || !draft ? <div className="muted">Loading…</div> : (
          <div className="modal-body">
            <section>
              <h3>API Keys</h3>
              <p className="muted small">
                Stored in your local <code>.env</code>. Leave blank to keep the current value.
              </p>
              {KEY_ORDER.map((k) => (
                <div className="form-row" key={k}>
                  <label>
                    {KEY_LABELS[k]}
                    <span className={`status-dot ${snap.keys[k] ? "on" : "off"}`}>
                      {snap.keys[k] ? "set" : "not set"}
                    </span>
                  </label>
                  <input
                    type="password"
                    placeholder={snap.keys[k] ? "•••••••• (configured)" : "paste key…"}
                    value={keyInputs[k] ?? ""}
                    onChange={(e) => setKeyInputs((s) => ({ ...s, [k]: e.target.value }))}
                  />
                </div>
              ))}
              <button onClick={saveKeys} disabled={savingKeys}>
                {savingKeys ? "Saving…" : "Save keys"}
              </button>
            </section>

            <section>
              <h3>Models</h3>
              {snap.enabledLlms.length === 0 && (
                <p className="muted small">No models enabled — add an API key above.</p>
              )}
              {snap.enabledLlms.map((llm) => (
                <div className="form-row" key={llm}>
                  <label>
                    <span className={`badge llm-${llm}`}>{llm}</span>
                  </label>
                  <select
                    value={draft.tiers[llm]}
                    onChange={(e) =>
                      setDraft({ ...draft, tiers: { ...draft.tiers, [llm]: e.target.value as Tier } })}
                  >
                    {TIERS.map((t) => (
                      <option key={t} value={t}>
                        {t} — {snap.tiers[llm][t]}
                      </option>
                    ))}
                  </select>
                </div>
              ))}

              <div className="form-row">
                <label title="Writes the final summary from both rounds of responses">
                  Final-summary model
                </label>
                <select
                  value={draft.finalSummaryLlm ?? ""}
                  onChange={(e) =>
                    setDraft({
                      ...draft,
                      finalSummaryLlm: (e.target.value || null) as LlmName | null,
                    })}
                >
                  <option value="">auto (first enabled)</option>
                  {snap.enabledLlms.map((llm) => <option key={llm} value={llm}>{llm}</option>)}
                </select>
              </div>
            </section>

            <section>
              <h3>Web Search</h3>
              <label className="check-row">
                <input
                  type="checkbox"
                  checked={draft.useWebSearch}
                  disabled={!snap.webSearchAvailable}
                  onChange={(e) => setDraft({ ...draft, useWebSearch: e.target.checked })}
                />
                Ground research in live web results
                {!snap.webSearchAvailable && (
                  <span className="muted small">(add a Tavily key to enable)</span>
                )}
              </label>
              <div className="form-row">
                <label>Max results</label>
                <input
                  type="number"
                  min={1}
                  max={20}
                  value={draft.searchMaxResults}
                  onChange={(e) =>
                    setDraft({ ...draft, searchMaxResults: Number(e.target.value) || 1 })}
                />
              </div>
              <label className="check-row">
                <input
                  type="checkbox"
                  checked={draft.searchFullContent}
                  onChange={(e) => setDraft({ ...draft, searchFullContent: e.target.checked })}
                />
                Fetch full article text (slower, more tokens)
              </label>
            </section>

            <div className="modal-actions">
              <button className="primary" onClick={saveSettings} disabled={savingSettings}>
                {savingSettings ? "Saving…" : "Save settings"}
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
