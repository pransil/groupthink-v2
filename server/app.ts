/**
 * app.ts — Builds the Hono application from injected dependencies.
 *
 * Kept free of provider-SDK imports so tests can construct the full app with a
 * fake GroupThink factory and a temp topics dir.
 */

import { Hono } from "hono";
import { cors } from "hono/cors";
import { SessionManager } from "./core/sessionManager.ts";
import type { GroupThinkFactory } from "./core/sessionManager.ts";
import { topicsRoute } from "./routes/topics.ts";
import { iterationsRoute } from "./routes/iterations.ts";
import { settingsRoute } from "./routes/settings.ts";

export interface AppDeps {
  /** Builds a configured GroupThink for each run. */
  makeGroupThink: GroupThinkFactory;
  /** Topics directory (defaults to config.topicsDir() when omitted). */
  baseDir?: string;
  /** Where app_settings.json lives (defaults to config.settingsFile()). */
  settingsPath?: string;
  /** Where the .env file lives (defaults to config.envFile()). */
  envPath?: string;
}

export function createApp(deps: AppDeps): Hono {
  const sessions = new SessionManager(deps.makeGroupThink, { baseDir: deps.baseDir });

  const app = new Hono();
  app.use("/api/*", cors());

  app.get("/api/health", (c) => c.json({ ok: true }));

  app.route(
    "/api/settings",
    settingsRoute({
      settingsPath: deps.settingsPath,
      envPath: deps.envPath,
    }),
  );

  // Topic CRUD + file reads, and the streaming run endpoint, share the /api/topics base.
  app.route("/api/topics", topicsRoute(deps.baseDir));
  app.route("/api/topics", iterationsRoute(sessions));

  return app;
}
