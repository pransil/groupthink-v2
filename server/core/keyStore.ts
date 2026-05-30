/**
 * keyStore.ts — Read/update API keys.
 *
 * Keys live in environment variables (loaded from .env). The UI can set them at
 * runtime: we merge them into the .env file (so they persist) and call
 * Deno.env.set so the change takes effect immediately without a restart.
 *
 * Secrets are never returned — only a boolean "is it set?" status.
 */

import { existsSync } from "@std/fs";
import { envFile } from "../config.ts";

/** Logical key name → environment variable. */
export const KEY_ENV = {
  anthropic: "ANTHROPIC_API_KEY",
  openai: "OPENAI_API_KEY",
  gemini: "GEMINI_API_KEY",
  deepseek: "DEEPSEEK_API_KEY",
  tavily: "TAVILY_API_KEY",
} as const;

export type KeyName = keyof typeof KEY_ENV;

const KEY_NAMES = Object.keys(KEY_ENV) as KeyName[];

/** Which keys currently have a non-empty value (never returns the values). */
export function keyStatus(): Record<KeyName, boolean> {
  const status = {} as Record<KeyName, boolean>;
  for (const name of KEY_NAMES) {
    status[name] = (Deno.env.get(KEY_ENV[name]) ?? "") !== "";
  }
  return status;
}

/** Update one line of `.env`-style text, replacing or appending `KEY=value`. */
function upsertEnvLine(lines: string[], key: string, value: string): string[] {
  const idx = lines.findIndex((l) => l.match(new RegExp(`^\\s*${key}\\s*=`)));
  const entry = `${key}=${value}`;
  if (idx === -1) return [...lines, entry];
  const next = [...lines];
  next[idx] = entry;
  return next;
}

/**
 * Merge key updates into the .env file and apply them to the live process env.
 * An empty-string value clears the key. Returns the new key status.
 */
export async function setKeys(
  updates: Partial<Record<KeyName, string>>,
  path: string = envFile(),
): Promise<Record<KeyName, boolean>> {
  let lines = existsSync(path) ? (await Deno.readTextFile(path)).split("\n") : [];

  for (const [name, value] of Object.entries(updates) as [KeyName, string][]) {
    if (!(name in KEY_ENV) || typeof value !== "string") continue;
    const envVar = KEY_ENV[name];
    lines = upsertEnvLine(lines, envVar, value);
    if (value) Deno.env.set(envVar, value);
    else Deno.env.delete(envVar);
  }

  await Deno.writeTextFile(path, lines.join("\n"));
  return keyStatus();
}
