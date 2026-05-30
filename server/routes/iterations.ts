/**
 * routes/iterations.ts — Run a GroupThink iteration and stream progress as SSE.
 *
 * Each IterationEvent is sent as its own SSE message (event name = event.type,
 * data = JSON). Because GroupThink emits `llm_done` the instant each model
 * finishes, the client receives per-model results as they arrive.
 */

import { Hono } from "hono";
import { streamSSE } from "hono/streaming";
import type { IterationEvent } from "../../shared/types.ts";
import type { SessionManager } from "../core/sessionManager.ts";

export function iterationsRoute(sm: SessionManager): Hono {
  const app = new Hono();

  app.post("/:slug/run", async (c) => {
    const slug = c.req.param("slug");
    const body = await c.req.json().catch(() => ({})) as {
      query?: string;
      webSearchQuery?: string;
    };
    if (!body.query?.trim()) return c.json({ error: "query is required" }, 400);

    // Resolve the session up front so missing-topic / busy errors are plain HTTP.
    let session;
    try {
      session = sm.open(slug);
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : String(err) }, 404);
    }
    if (session.isRunning) return c.json({ error: "iteration already running" }, 409);

    return streamSSE(c, async (stream) => {
      // Bridge GroupThink's synchronous onEvent into the async SSE writer via a
      // small queue, preserving event order and applying write backpressure.
      const queue: IterationEvent[] = [];
      let wake: (() => void) | null = null;
      let finished = false;

      const onEvent = (event: IterationEvent) => {
        queue.push(event);
        wake?.();
        wake = null;
      };

      const runPromise = sm.runIteration(session, body.query!, {
        webSearchQuery: body.webSearchQuery,
        onEvent,
      }).finally(() => {
        finished = true;
        wake?.();
        wake = null;
      });

      while (!finished || queue.length > 0) {
        if (queue.length === 0) {
          await new Promise<void>((resolve) => (wake = resolve));
          continue;
        }
        const event = queue.shift()!;
        await stream.writeSSE({ event: event.type, data: JSON.stringify(event) });
      }

      await runPromise;
    });
  });

  return app;
}
