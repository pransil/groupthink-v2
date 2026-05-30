import { useCallback, useEffect, useState } from "react";
import type { LlmName, TopicDetail, TopicSummary } from "./types.ts";
import { createTopic, getSettings, getTopic, listTopics } from "./api/client.ts";
import { Sidebar } from "./components/Sidebar.tsx";
import { TopicPanel } from "./components/TopicPanel.tsx";
import { SettingsModal } from "./components/SettingsModal.tsx";
import { ToastProvider, useToast } from "./components/Toasts.tsx";

function Workspace() {
  const { notify } = useToast();
  const [topics, setTopics] = useState<TopicSummary[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const [detail, setDetail] = useState<TopicDetail | null>(null);
  const [enabledLlms, setEnabledLlms] = useState<LlmName[]>([]);
  const [showSettings, setShowSettings] = useState(false);

  const refreshTopics = useCallback(async () => {
    try {
      setTopics(await listTopics());
    } catch (err) {
      notify(err instanceof Error ? err.message : String(err), "error");
    }
  }, [notify]);

  const refreshDetail = useCallback(async (slug: string) => {
    try {
      setDetail(await getTopic(slug));
    } catch (err) {
      notify(err instanceof Error ? err.message : String(err), "error");
    }
  }, [notify]);

  useEffect(() => {
    refreshTopics();
    getSettings().then((s) => setEnabledLlms(s.enabledLlms)).catch(() => {});
  }, [refreshTopics]);

  useEffect(() => {
    if (selected) refreshDetail(selected);
    else setDetail(null);
  }, [selected, refreshDetail]);

  async function handleCreate(name: string) {
    const summary = await createTopic(name);
    await refreshTopics();
    setSelected(summary.slug);
  }

  const onRunComplete = useCallback(() => {
    if (selected) refreshDetail(selected);
    refreshTopics();
  }, [selected, refreshDetail, refreshTopics]);

  return (
    <div className="app">
      <Sidebar
        topics={topics}
        selected={selected}
        onSelect={setSelected}
        onCreate={handleCreate}
        onOpenSettings={() => setShowSettings(true)}
      />
      {detail
        ? (
          <TopicPanel
            key={detail.slug}
            detail={detail}
            enabledLlms={enabledLlms}
            onRunComplete={onRunComplete}
          />
        )
        : (
          <main className="panel empty-panel">
            <div className="empty">
              <h2>Welcome to Groupthink</h2>
              <p>Create or select a topic to start researching across multiple models.</p>
              {enabledLlms.length === 0 && (
                <p>
                  No models enabled yet —{" "}
                  <button className="link" onClick={() => setShowSettings(true)}>
                    add API keys in Settings
                  </button>.
                </p>
              )}
            </div>
          </main>
        )}

      {showSettings && (
        <SettingsModal
          onClose={() => setShowSettings(false)}
          onChanged={setEnabledLlms}
        />
      )}
    </div>
  );
}

export function App() {
  return (
    <ToastProvider>
      <Workspace />
    </ToastProvider>
  );
}
