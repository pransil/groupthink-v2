/**
 * topicManager.ts — Manages topic directories, versioned topic files, and the
 * naming/creation of all iteration output files.
 *
 * The on-disk layout is kept byte-compatible with the Python version so existing
 * topics/ directories load unchanged:
 *
 *   topics/<slug>/
 *     topic.md                          # current topic definition
 *     topic_v01.md, topic_v02.md, ...   # auto-archived prior versions
 *     sources.md                        # running list of useful sources
 *     iter_01_claude.md
 *     iter_01_gpt.md
 *     iter_01_groupthink_input.md
 *     iter_01_groupthink_claude.md
 *     iter_01_summary.md
 *     iter_02_...
 */

import { basename, join } from "@std/path";
import { existsSync } from "@std/fs";
import { topicsDir } from "../config.ts";

// ── Helpers ────────────────────────────────────────────────────────────────────

/** Convert a topic name to a safe directory name. */
export function slugify(name: string): string {
  return name
    .trim()
    .toLowerCase()
    .replace(/[^\w\s-]/g, "") // strip punctuation
    .replace(/[\s_]+/g, "-") // spaces/underscores -> hyphens
    .replace(/-+/g, "-") // collapse hyphens
    .replace(/^-+|-+$/g, "") // trim leading/trailing hyphens
    .slice(0, 80); // cap length
}

function iterPrefix(iteration: number): string {
  return `iter_${String(iteration).padStart(2, "0")}`;
}

function nowStamp(): string {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${
    p(d.getMinutes())
  }`;
}

// ── TopicManager ────────────────────────────────────────────────────────────────

export class TopicManager {
  readonly dir: string;
  readonly slug: string;

  constructor(topicDir: string) {
    this.dir = topicDir;
    this.slug = basename(topicDir);
  }

  // ── Construction ──────────────────────────────────────────────────────────

  /** Create a new topic directory. Throws if it already exists. */
  static async create(
    name: string,
    description = "",
    baseDir: string = topicsDir(),
  ): Promise<TopicManager> {
    const slug = slugify(name);
    const dir = join(baseDir, slug);
    if (existsSync(dir)) {
      throw new Error(
        `Topic '${slug}' already exists. Use TopicManager.load() instead.`,
      );
    }
    await Deno.mkdir(dir, { recursive: true });
    const tm = new TopicManager(dir);
    await Deno.writeTextFile(tm.topicFile(), initialTopicMd(name, description));
    await Deno.writeTextFile(tm.sourcesFile(), initialSourcesMd(name));
    return tm;
  }

  /** Load an existing topic by slug. Throws if missing. */
  static load(slug: string, baseDir: string = topicsDir()): TopicManager {
    const dir = join(baseDir, slug);
    if (!existsSync(dir)) {
      throw new Error(`No topic directory found for slug '${slug}'.`);
    }
    return new TopicManager(dir);
  }

  /** All existing topics, sorted by slug. */
  static listAll(baseDir: string = topicsDir()): TopicManager[] {
    if (!existsSync(baseDir)) return [];
    const topics: TopicManager[] = [];
    for (const entry of Deno.readDirSync(baseDir)) {
      if (entry.isDirectory) {
        topics.push(new TopicManager(join(baseDir, entry.name)));
      }
    }
    return topics.sort((a, b) => a.slug.localeCompare(b.slug));
  }

  // ── Topic file ──────────────────────────────────────────────────────────────

  topicFile(): string {
    return join(this.dir, "topic.md");
  }

  async readTopic(): Promise<string> {
    return await Deno.readTextFile(this.topicFile());
  }

  /** Archive current topic.md as topic_vNN.md, then write new content. */
  async updateTopic(newContent: string): Promise<string> {
    const current = this.topicFile();
    if (existsSync(current)) {
      const version = this.nextTopicVersion();
      const archive = join(
        this.dir,
        `topic_v${String(version).padStart(2, "0")}.md`,
      );
      await Deno.copyFile(current, archive);
    }
    await Deno.writeTextFile(current, newContent);
    return current;
  }

  private nextTopicVersion(): number {
    let max = 0;
    for (const p of this.glob(/^topic_v(\d+)\.md$/)) {
      const m = basename(p).match(/^topic_v(\d+)\.md$/);
      if (m) max = Math.max(max, Number(m[1]));
    }
    return max + 1;
  }

  /** Archived topic version files, oldest first. */
  topicVersions(): string[] {
    return this.glob(/^topic_v\d+\.md$/).sort((a, b) => basename(a).localeCompare(basename(b)));
  }

  // ── Sources file ──────────────────────────────────────────────────────────────

  sourcesFile(): string {
    return join(this.dir, "sources.md");
  }

  async readSources(): Promise<string> {
    return await Deno.readTextFile(this.sourcesFile());
  }

  /** Append a source entry to sources.md. */
  async appendSource(source: string, notes = ""): Promise<void> {
    let entry = `\n- ${source}`;
    if (notes) entry += `\n  - ${notes}`;
    await Deno.writeTextFile(this.sourcesFile(), entry + "\n", {
      append: true,
    });
  }

  // ── Iteration files ─────────────────────────────────────────────────────────

  /** Highest iteration number present (0 if none). */
  currentIteration(): number {
    let max = 0;
    for (const p of this.glob(/^iter_(\d+)_/)) {
      const m = basename(p).match(/^iter_(\d+)_/);
      if (m) max = Math.max(max, Number(m[1]));
    }
    return max;
  }

  nextIteration(): number {
    return this.currentIteration() + 1;
  }

  /** Path for a specific iteration file, e.g. label 'claude', 'summary'. */
  iterFile(iteration: number, label: string): string {
    return join(this.dir, `${iterPrefix(iteration)}_${label}.md`);
  }

  async writeIterFile(
    iteration: number,
    label: string,
    content: string,
  ): Promise<string> {
    const path = this.iterFile(iteration, label);
    await Deno.writeTextFile(path, content);
    return path;
  }

  async readIterFile(iteration: number, label: string): Promise<string | null> {
    const path = this.iterFile(iteration, label);
    if (!existsSync(path)) return null;
    return await Deno.readTextFile(path);
  }

  /** All files for a given iteration, keyed by label (strips "iter_NN_"). */
  iterFilesFor(iteration: number): Record<string, string> {
    const prefix = iterPrefix(iteration);
    const result: Record<string, string> = {};
    for (const p of this.glob(new RegExp(`^${prefix}_.+\\.md$`)).sort()) {
      const name = basename(p);
      const label = name.slice(prefix.length + 1, -3); // drop "iter_NN_" and ".md"
      result[label] = p;
    }
    return result;
  }

  /** Sorted list of all iteration numbers present. */
  allIterations(): number[] {
    const nums = new Set<number>();
    for (const p of this.glob(/^iter_(\d+)_/)) {
      const m = basename(p).match(/^iter_(\d+)_/);
      if (m) nums.add(Number(m[1]));
    }
    return [...nums].sort((a, b) => a - b);
  }

  // ── Internal ──────────────────────────────────────────────────────────────────

  /** Return full paths of files in this dir whose basename matches `pattern`. */
  private glob(pattern: RegExp): string[] {
    if (!existsSync(this.dir)) return [];
    const out: string[] = [];
    for (const entry of Deno.readDirSync(this.dir)) {
      if (entry.isFile && pattern.test(entry.name)) {
        out.push(join(this.dir, entry.name));
      }
    }
    return out;
  }
}

// ── File content templates ──────────────────────────────────────────────────────

function initialTopicMd(name: string, description: string): string {
  const body = description.trim() || "_No description yet._";
  return `# ${name}

**Created:** ${nowStamp()}

## Topic Description

${body}

## Research Questions

_Add your research questions here._

## Scope & Constraints

_Define scope, time frame, geographic focus, etc._

## Notes

_Running notes go here._
`;
}

function initialSourcesMd(name: string): string {
  return `# Sources — ${name}

**Created:** ${nowStamp()}

## Curated Sources

_Sources will be added here as the research progresses._
`;
}
