import { assert, assertEquals, assertRejects, assertStringIncludes } from "@std/assert";
import { existsSync } from "@std/fs";
import { slugify, TopicManager } from "../server/core/topicManager.ts";

/** Run `fn` with a fresh temp topics dir that is always cleaned up. */
async function withTempBase(
  fn: (base: string) => Promise<void>,
): Promise<void> {
  const base = await Deno.makeTempDir({ prefix: "groupthink_test_" });
  try {
    await fn(base);
  } finally {
    await Deno.remove(base, { recursive: true });
  }
}

Deno.test("slugify normalizes names", () => {
  assertEquals(
    slugify("Quantum Computing & Cryptography!"),
    "quantum-computing-cryptography",
  );
  assertEquals(
    slugify("  Multiple   Spaces_and_underscores "),
    "multiple-spaces-and-underscores",
  );
});

Deno.test("create writes topic.md and sources.md", async () => {
  await withTempBase(async (base) => {
    const tm = await TopicManager.create(
      "Quantum Computing",
      "A study of qubits",
      base,
    );
    assertEquals(tm.slug, "quantum-computing");
    assert(existsSync(tm.topicFile()));
    assert(existsSync(tm.sourcesFile()));
    assertStringIncludes(await tm.readTopic(), "# Quantum Computing");
    assertStringIncludes(await tm.readTopic(), "A study of qubits");
  });
});

Deno.test("create rejects duplicate topics", async () => {
  await withTempBase(async (base) => {
    await TopicManager.create("Dup", "", base);
    await assertRejects(
      () => TopicManager.create("Dup", "", base),
      Error,
      "already exists",
    );
  });
});

Deno.test("load throws for missing slug", () => {
  try {
    TopicManager.load("does-not-exist", "/tmp/groupthink_nope");
    throw new Error("should have thrown");
  } catch (e) {
    assertStringIncludes((e as Error).message, "No topic directory");
  }
});

Deno.test("listAll returns topics sorted by slug", async () => {
  await withTempBase(async (base) => {
    await TopicManager.create("Zebra", "", base);
    await TopicManager.create("Apple", "", base);
    assertEquals(TopicManager.listAll(base).map((t) => t.slug), [
      "apple",
      "zebra",
    ]);
  });
});

Deno.test("updateTopic archives prior versions", async () => {
  await withTempBase(async (base) => {
    const tm = await TopicManager.create("Versioned", "", base);
    await tm.updateTopic("# v1 content");
    await tm.updateTopic("# v2 content");
    assertEquals(await tm.readTopic(), "# v2 content");
    const versions = tm.topicVersions().map((p) => p.split("/").pop());
    assertEquals(versions, ["topic_v01.md", "topic_v02.md"]);
  });
});

Deno.test("appendSource appends to sources.md", async () => {
  await withTempBase(async (base) => {
    const tm = await TopicManager.create("Sourced", "", base);
    await tm.appendSource("https://example.com", "a note");
    const sources = await tm.readSources();
    assertStringIncludes(sources, "https://example.com");
    assertStringIncludes(sources, "a note");
  });
});

Deno.test("iteration tracking and file grouping", async () => {
  await withTempBase(async (base) => {
    const tm = await TopicManager.create("Iters", "", base);
    assertEquals(tm.currentIteration(), 0);
    assertEquals(tm.nextIteration(), 1);

    await tm.writeIterFile(1, "claude", "# claude output");
    await tm.writeIterFile(1, "gpt", "# gpt output");
    await tm.writeIterFile(1, "summary", "# summary");
    await tm.writeIterFile(2, "claude", "# claude v2");

    assertEquals(tm.currentIteration(), 2);
    assertEquals(tm.allIterations(), [1, 2]);

    const iter1 = tm.iterFilesFor(1);
    assertEquals(Object.keys(iter1).sort(), ["claude", "gpt", "summary"]);

    assertEquals(await tm.readIterFile(1, "claude"), "# claude output");
    assertEquals(await tm.readIterFile(1, "missing"), null);
  });
});

Deno.test("groupthink_ labels survive the strip", async () => {
  await withTempBase(async (base) => {
    const tm = await TopicManager.create("Labels", "", base);
    await tm.writeIterFile(1, "groupthink_input", "x");
    await tm.writeIterFile(1, "groupthink_claude", "y");
    const files = tm.iterFilesFor(1);
    assert("groupthink_input" in files);
    assert("groupthink_claude" in files);
  });
});
