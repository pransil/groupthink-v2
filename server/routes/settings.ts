/**
 * routes/settings.ts — Read/update app settings and API keys.
 *
 * Secrets are never returned: keys are reported only as booleans. Settings and
 * key file paths are injectable so route tests stay isolated.
 */

import { Hono } from "hono";
import { LLM_NAMES } from "../../shared/types.ts";
import { enabledLlms, MODEL_TIERS, tavilyApiKey } from "../config.ts";
import { loadSettings, normalizeSettings, saveSettings } from "../core/appSettings.ts";
import { type KeyName, keyStatus, setKeys } from "../core/keyStore.ts";

export interface SettingsRouteOptions {
  settingsPath?: string;
  envPath?: string;
}

export function settingsRoute(opts: SettingsRouteOptions = {}): Hono {
  const app = new Hono();

  const snapshot = () => ({
    keys: keyStatus(),
    enabledLlms: enabledLlms(),
    allLlms: LLM_NAMES,
    tiers: MODEL_TIERS,
    webSearchAvailable: tavilyApiKey() !== "",
    settings: loadSettings(opts.settingsPath),
  });

  app.get("/", (c) => c.json(snapshot()));

  app.put("/", async (c) => {
    const body = await c.req.json().catch(() => ({}));
    // Merge incoming over current, then normalize to drop anything invalid.
    const merged = normalizeSettings({ ...loadSettings(opts.settingsPath), ...body });
    await saveSettings(merged, opts.settingsPath);
    return c.json({ settings: merged, enabledLlms: enabledLlms() });
  });

  app.put("/keys", async (c) => {
    const body = await c.req.json().catch(() => ({})) as Partial<Record<KeyName, string>>;
    const keys = await setKeys(body, opts.envPath);
    return c.json({ keys, enabledLlms: enabledLlms() });
  });

  return app;
}
