/**
 * sessionManager.ts — Tracks open research topics and their run state.
 *
 * A lightweight in-memory registry the server/UI uses to know which topics are
 * open, what iteration each is on, and whether a run is in progress.
 *
 * GroupThink is supplied via an injected factory so the manager stays decoupled
 * from how the orchestrator is configured (settings, keys, etc.) — and fully
 * testable with fakes.
 */

import type { IterationResult } from "../../shared/types.ts";
import type { GroupThink, RunOptions } from "./groupthink.ts";
import { TopicManager } from "./topicManager.ts";
import { slugify } from "./topicManager.ts";

export type SessionState = "idle" | "running" | "error";

export class TopicSession {
  topic: TopicManager;
  state: SessionState = "idle";
  lastResult: IterationResult | null = null;
  errorMessage = "";

  constructor(topic: TopicManager) {
    this.topic = topic;
  }

  get slug(): string {
    return this.topic.slug;
  }

  get currentIteration(): number {
    return this.topic.currentIteration();
  }

  get isRunning(): boolean {
    return this.state === "running";
  }
}

type OnSessionChange = (session: TopicSession) => void;

/**
 * Builds a configured GroupThink for a run (called fresh so it can pick up
 * current settings). May be async — e.g. when constructing real provider clients.
 */
export type GroupThinkFactory = () => GroupThink | Promise<GroupThink>;

export class SessionManager {
  private sessions = new Map<string, TopicSession>();
  private listeners: OnSessionChange[] = [];
  private makeGroupThink: GroupThinkFactory;
  private baseDir?: string;

  constructor(makeGroupThink: GroupThinkFactory, opts: { baseDir?: string } = {}) {
    this.makeGroupThink = makeGroupThink;
    this.baseDir = opts.baseDir;
  }

  // ── Session lifecycle ──────────────────────────────────────────────────────

  open(slug: string): TopicSession {
    const existing = this.sessions.get(slug);
    if (existing) return existing;
    const topic = this.baseDir ? TopicManager.load(slug, this.baseDir) : TopicManager.load(slug);
    const session = new TopicSession(topic);
    this.sessions.set(slug, session);
    return session;
  }

  async openOrCreate(name: string, description = ""): Promise<TopicSession> {
    const slug = slugify(name);
    const existing = this.sessions.get(slug);
    if (existing) return existing;
    let topic: TopicManager;
    try {
      topic = this.baseDir ? TopicManager.load(slug, this.baseDir) : TopicManager.load(slug);
    } catch {
      topic = this.baseDir
        ? await TopicManager.create(name, description, this.baseDir)
        : await TopicManager.create(name, description);
    }
    const session = new TopicSession(topic);
    this.sessions.set(session.slug, session);
    return session;
  }

  close(slug: string): void {
    this.sessions.delete(slug);
  }

  closeAll(): void {
    this.sessions.clear();
  }

  get openSlugs(): string[] {
    return [...this.sessions.keys()];
  }

  get allSessions(): TopicSession[] {
    return [...this.sessions.values()];
  }

  get(slug: string): TopicSession | undefined {
    return this.sessions.get(slug);
  }

  // ── Running iterations ──────────────────────────────────────────────────────

  /**
   * Run a GroupThink iteration for a session. Updates state, notifies listeners.
   * Never throws — failures land in IterationResult.errors. Re-entrant runs on a
   * busy session are rejected.
   */
  async runIteration(
    session: TopicSession,
    query: string,
    opts: RunOptions = {},
  ): Promise<IterationResult> {
    if (session.isRunning) {
      throw new Error(`Session '${session.slug}' is already running.`);
    }
    session.state = "running";
    session.errorMessage = "";
    this.notify(session);

    let result: IterationResult;
    try {
      const gt = await this.makeGroupThink();
      result = await gt.run(session.topic, query, opts);
      session.lastResult = result;
      session.state = result.errors.length > 0 ? "error" : "idle";
      if (result.errors.length > 0) session.errorMessage = result.errors.join("; ");
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      result = {
        iteration: session.currentIteration,
        topicSlug: session.slug,
        query,
        initialResponses: [],
        groupthinkResponses: [],
        searchResult: null,
        files: {},
        summary: "",
        errors: [message],
        ok: false,
      };
      session.lastResult = result;
      session.state = "error";
      session.errorMessage = message;
    } finally {
      this.notify(session);
    }
    return result;
  }

  // ── Change listeners (for UI reactivity) ──────────────────────────────────────

  addListener(cb: OnSessionChange): void {
    this.listeners.push(cb);
  }

  removeListener(cb: OnSessionChange): void {
    this.listeners = this.listeners.filter((l) => l !== cb);
  }

  private notify(session: TopicSession): void {
    for (const cb of this.listeners) {
      try {
        cb(session);
      } catch {
        // listener errors must not break a run
      }
    }
  }

  static listAllTopics(baseDir?: string): TopicManager[] {
    return baseDir ? TopicManager.listAll(baseDir) : TopicManager.listAll();
  }
}
