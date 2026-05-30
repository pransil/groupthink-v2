/**
 * routes/topics.ts — REST endpoints for topic CRUD and reading Markdown files.
 */

import { Hono } from "hono";
import type { TopicSummary } from "../../shared/types.ts";
import { TopicManager } from "../core/topicManager.ts";
import { CostTracker } from "../core/costTracker.ts";

/** Extract a display name from a topic's topic.md H1 (falls back to slug). */
async function topicName(topic: TopicManager): Promise<string> {
  try {
    const content = await topic.readTopic();
    const m = content.match(/^#\s+(.+)$/m);
    if (m) return m[1].trim();
  } catch {
    // missing/unreadable — fall through
  }
  return topic.slug;
}

async function summarize(topic: TopicManager): Promise<TopicSummary> {
  return {
    slug: topic.slug,
    name: await topicName(topic),
    currentIteration: topic.currentIteration(),
    totalCostUsd: CostTracker.load(topic.dir).totalCost(),
  };
}

export function topicsRoute(baseDir?: string): Hono {
  const load = (slug: string) =>
    baseDir ? TopicManager.load(slug, baseDir) : TopicManager.load(slug);
  const listAll = () => baseDir ? TopicManager.listAll(baseDir) : TopicManager.listAll();

  const app = new Hono();

  // List all topics
  app.get("/", async (c) => {
    const summaries = await Promise.all(listAll().map(summarize));
    return c.json(summaries);
  });

  // Create a topic
  app.post("/", async (c) => {
    const body = await c.req.json().catch(() => ({})) as { name?: string; description?: string };
    if (!body.name?.trim()) return c.json({ error: "name is required" }, 400);
    try {
      const topic = baseDir
        ? await TopicManager.create(body.name, body.description ?? "", baseDir)
        : await TopicManager.create(body.name, body.description ?? "");
      return c.json(await summarize(topic), 201);
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : String(err) }, 409);
    }
  });

  // Topic detail: topic.md + sources.md + iteration list + costs
  app.get("/:slug", async (c) => {
    try {
      const topic = load(c.req.param("slug"));
      const ct = CostTracker.load(topic.dir);
      return c.json({
        slug: topic.slug,
        name: await topicName(topic),
        topic: await topic.readTopic(),
        sources: await topic.readSources(),
        iterations: topic.allIterations(),
        totalCostUsd: ct.totalCost(),
        costByLlm: ct.costByLlm(),
      });
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : String(err) }, 404);
    }
  });

  // All Markdown files for one iteration, keyed by label
  app.get("/:slug/iterations/:n", async (c) => {
    const n = Number(c.req.param("n"));
    if (!Number.isInteger(n) || n < 1) return c.json({ error: "invalid iteration" }, 400);
    try {
      const topic = load(c.req.param("slug"));
      const labels = topic.iterFilesFor(n);
      const files: Record<string, string> = {};
      for (const label of Object.keys(labels)) {
        files[label] = (await topic.readIterFile(n, label)) ?? "";
      }
      return c.json({ iteration: n, files });
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : String(err) }, 404);
    }
  });

  return app;
}
