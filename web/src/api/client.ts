import type {
  AppSettings,
  IterationEvent,
  KeyName,
  LlmName,
  SettingsSnapshot,
  TopicDetail,
  TopicSummary,
} from "../types.ts";

const BASE = "/api";

async function json<T>(res: Response): Promise<T> {
  if (!res.ok) {
    const body = await res.json().catch(() => ({})) as { error?: string };
    throw new Error(body.error ?? `HTTP ${res.status}`);
  }
  return res.json() as Promise<T>;
}

export function listTopics(): Promise<TopicSummary[]> {
  return fetch(`${BASE}/topics`).then((r) => json<TopicSummary[]>(r));
}

export function createTopic(name: string, description = ""): Promise<TopicSummary> {
  return fetch(`${BASE}/topics`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name, description }),
  }).then((r) => json<TopicSummary>(r));
}

export function getTopic(slug: string): Promise<TopicDetail> {
  return fetch(`${BASE}/topics/${encodeURIComponent(slug)}`).then((r) => json<TopicDetail>(r));
}

export function getIteration(
  slug: string,
  n: number,
): Promise<{ iteration: number; files: Record<string, string> }> {
  return fetch(`${BASE}/topics/${encodeURIComponent(slug)}/iterations/${n}`).then((r) =>
    json(r)
  );
}

export function getSettings(): Promise<SettingsSnapshot> {
  return fetch(`${BASE}/settings`).then((r) => json<SettingsSnapshot>(r));
}

export function putSettings(
  patch: Partial<AppSettings>,
): Promise<{ settings: AppSettings; enabledLlms: LlmName[] }> {
  return fetch(`${BASE}/settings`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(patch),
  }).then((r) => json(r));
}

export function putKeys(
  updates: Partial<Record<KeyName, string>>,
): Promise<{ keys: Record<KeyName, boolean>; enabledLlms: LlmName[] }> {
  return fetch(`${BASE}/settings/keys`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(updates),
  }).then((r) => json(r));
}

export interface RunBody {
  query: string;
  webSearchQuery?: string;
}

/**
 * POST a run and consume the SSE stream, invoking `onEvent` for each event.
 * Uses fetch (not EventSource) because the endpoint is a POST with a body.
 */
export async function runIteration(
  slug: string,
  body: RunBody,
  onEvent: (event: IterationEvent) => void,
  signal?: AbortSignal,
): Promise<void> {
  const res = await fetch(`${BASE}/topics/${encodeURIComponent(slug)}/run`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal,
  });
  if (!res.ok || !res.body) {
    const err = await res.json().catch(() => ({})) as { error?: string };
    throw new Error(err.error ?? `HTTP ${res.status}`);
  }

  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = "";
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += value;
    // SSE frames are separated by a blank line.
    let sep: number;
    while ((sep = buffer.indexOf("\n\n")) !== -1) {
      const frame = buffer.slice(0, sep);
      buffer = buffer.slice(sep + 2);
      const dataLine = frame.split("\n").find((l) => l.startsWith("data:"));
      if (!dataLine) continue;
      const payload = dataLine.slice("data:".length).trim();
      if (!payload) continue;
      try {
        onEvent(JSON.parse(payload) as IterationEvent);
      } catch {
        // ignore malformed frame
      }
    }
  }
}
