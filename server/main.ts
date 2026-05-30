/**
 * main.ts — Production entry point. Wires real provider clients into the app and
 * serves it. Run with `deno task serve` (or `deno task dev` for watch mode).
 */

import { createApp } from "./app.ts";
import { createGroupThinkFromSettings } from "./appFactory.ts";
import { enabledLlms, validate } from "./config.ts";

const PORT = Number(Deno.env.get("PORT") ?? "8000");

// Build a fresh orchestrator per run so key/setting changes take effect live.
const app = createApp({ makeGroupThink: createGroupThinkFromSettings });

for (const warning of validate()) console.warn(`⚠️  ${warning}`);
console.log(`Groupthink server on http://localhost:${PORT}`);
console.log(`Enabled LLMs: ${enabledLlms().join(", ") || "(none — set API keys in Settings)"}`);

Deno.serve({ port: PORT }, app.fetch);
