import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { StarterError } from "./errors.js";
import { assertSafeRelativePath, isServableRelativePath, resolveInsideRoot } from "./security/pathGuard.js";
import {
  scanForInjection,
  UNTRUSTED_NOTICE,
  wrapUntrusted,
  type InjectionFinding,
} from "./security/injection.js";

/**
 * A small, dependency-free document index.
 *
 * It is deliberately not a search engine: for a few hundred Markdown files a
 * term-frequency score with title/heading boosts is fast, predictable, and
 * easy to read — which is the point of a starter you are meant to extend.
 * Swap this class for embeddings later; the tool contract does not change.
 */

export interface DocFile {
  /** Path relative to the documents root, always with forward slashes. */
  file: string;
  title: string;
  text: string;
  lines: string[];
}

export interface DocHit {
  file: string;
  title: string;
  /** 1-based line number of the first match. */
  line: number;
  score: number;
  matchedTerms: string[];
  /** Snippet wrapped in <<UNTRUSTED ...>> markers. */
  snippet: string;
  /** Prompt-injection findings inside the snippet, if any. */
  warnings: InjectionFinding[];
}

export interface SearchResult {
  query: string;
  total: number;
  offset: number;
  limit: number;
  hits: DocHit[];
  /** Offset for the next page, or null when this is the last page. */
  nextOffset: number | null;
  indexedFiles: number;
  notice: string;
  tookMs: number;
}

export interface LoadOptions {
  maxFiles?: number;
  maxFileBytes?: number;
}

const DEFAULT_MAX_FILES = 200;
const DEFAULT_MAX_FILE_BYTES = 128 * 1024;
const ALLOWED_EXTENSIONS = [".md", ".mdx", ".markdown", ".txt"];
const STOPWORDS = new Set([
  "the", "and", "for", "with", "how", "what", "why", "when", "where", "this",
  "that", "from", "into", "your", "you", "are", "was", "were", "can", "not",
  "does", "did", "use", "using", "about",
]);

function tokenize(query: string): string[] {
  const seen = new Set<string>();
  const terms: string[] = [];
  for (const raw of query.toLowerCase().split(/[^\p{L}\p{N}_]+/u)) {
    const term = raw.trim();
    if (term.length < 2 || STOPWORDS.has(term) || seen.has(term)) continue;
    seen.add(term);
    terms.push(term);
    if (terms.length === 12) break;
  }
  return terms;
}

function countOf(haystack: string, needle: string, cap = 25): number {
  let count = 0;
  let index = haystack.indexOf(needle);
  while (index !== -1 && count < cap) {
    count += 1;
    index = haystack.indexOf(needle, index + needle.length);
  }
  return count;
}

function titleOf(file: string, text: string): string {
  const heading = /^#\s+(.+)$/m.exec(text);
  if (heading?.[1]) return heading[1].trim();
  return path.posix.basename(file).replace(/\.[^.]+$/, "");
}

/**
 * Picks where the excerpt starts: the occurrence whose 420-character window
 * contains the most distinct query terms. Anchoring on the first raw match
 * would happily show a passing mention while the paragraph that actually
 * answers the question sits two lines later.
 */
function anchorFor(lowerText: string, terms: readonly string[], lookBehind = 160, lookAhead = 260): number {
  let bestIndex = -1;
  let bestDistinct = 0;
  for (const term of terms) {
    let index = lowerText.indexOf(term);
    let seen = 0;
    while (index !== -1 && seen < 10) {
      const window = lowerText.slice(Math.max(0, index - lookBehind), index + lookAhead);
      const distinct = terms.filter((candidate) => window.includes(candidate)).length;
      if (distinct > bestDistinct || (distinct === bestDistinct && bestIndex !== -1 && index < bestIndex)) {
        bestDistinct = distinct;
        bestIndex = index;
      }
      index = lowerText.indexOf(term, index + term.length);
      seen += 1;
    }
  }
  return bestIndex === -1 ? 0 : bestIndex;
}

export class DocIndex {
  private constructor(
    private readonly docs: DocFile[],
    readonly root: string,
  ) {}

  /** Reads every servable Markdown/text file under `root`, breadth first. */
  static async load(root: string, options: LoadOptions = {}): Promise<DocIndex> {
    const maxFiles = options.maxFiles ?? DEFAULT_MAX_FILES;
    const maxFileBytes = options.maxFileBytes ?? DEFAULT_MAX_FILE_BYTES;
    const docs: DocFile[] = [];
    const queue: string[] = [root];

    while (queue.length > 0 && docs.length < maxFiles) {
      const directory = queue.shift();
      if (directory === undefined) break;

      let entries;
      try {
        entries = await readdir(directory, { withFileTypes: true });
      } catch (error) {
        if (directory === root) {
          throw new StarterError(
            "INVALID_CONFIG",
            `documents root is not readable: ${root} (${(error as NodeJS.ErrnoException).code ?? "unknown"})`,
          );
        }
        continue;
      }
      entries.sort((left, right) => left.name.localeCompare(right.name));

      for (const entry of entries) {
        if (docs.length >= maxFiles) break;
        if (entry.name.startsWith(".") || entry.name === "node_modules") continue;
        const fullPath = path.join(directory, entry.name);
        if (entry.isDirectory()) {
          queue.push(fullPath);
          continue;
        }
        if (!entry.isFile()) continue;
        if (!ALLOWED_EXTENSIONS.some((extension) => entry.name.toLowerCase().endsWith(extension))) continue;

        const relativePath = path.relative(root, fullPath).split(path.sep).join("/");
        if (!isServableRelativePath(relativePath)) continue;

        // Re-open through the guard: a symlinked file that points outside the
        // root is skipped instead of served.
        let safePath: string;
        try {
          safePath = resolveInsideRoot(root, relativePath);
        } catch {
          continue;
        }

        const buffer = await readFile(safePath);
        if (buffer.byteLength > maxFileBytes) continue;
        const text = buffer.toString("utf8");
        docs.push({ file: relativePath, title: titleOf(relativePath, text), text, lines: text.split(/\r?\n/) });
      }
    }

    return new DocIndex(docs, root);
  }

  get size(): number {
    return this.docs.length;
  }

  files(): string[] {
    return this.docs.map((doc) => doc.file);
  }

  search(options: { query: string; limit?: number; offset?: number; pathPrefix?: string | undefined }): SearchResult {
    const startedAt = performance.now();
    const limit = options.limit ?? 5;
    const offset = options.offset ?? 0;
    const terms = tokenize(options.query);
    if (terms.length === 0) {
      throw new StarterError("INVALID_INPUT", "query needs at least one word of 2+ characters.");
    }

    // Throws on "../", absolute paths and dot-files before any filtering.
    const prefix = options.pathPrefix === undefined ? undefined : assertSafeRelativePath(options.pathPrefix);

    const scored: DocHit[] = [];
    for (const doc of this.docs) {
      if (prefix !== undefined && !(doc.file === prefix || doc.file.startsWith(`${prefix}/`))) continue;

      const body = doc.text.toLowerCase();
      const title = doc.title.toLowerCase();
      const headings = doc.lines
        .filter((line) => line.startsWith("#"))
        .join(" ")
        .toLowerCase();

      let score = 0;
      const matchedTerms: string[] = [];

      for (const term of terms) {
        const inBody = countOf(body, term);
        const inTitle = countOf(title, term, 3);
        const inHeadings = countOf(headings, term, 3);
        if (inBody + inTitle + inHeadings === 0) continue;
        matchedTerms.push(term);
        score += inBody + inTitle * 4 + inHeadings * 2;
      }
      if (matchedTerms.length === 0) continue;

      const anchor = anchorFor(body, matchedTerms);
      const from = Math.max(0, anchor - 160);
      const to = Math.min(doc.text.length, anchor + 260);
      const raw = doc.text.slice(from, to).replace(/\s+/g, " ").trim();
      const excerpt = `${from > 0 ? "…" : ""}${raw}${to < doc.text.length ? "…" : ""}`;

      scored.push({
        file: doc.file,
        title: doc.title,
        line: doc.text.slice(0, anchor).split(/\r?\n/).length,
        score: Math.round(score * 100) / 100,
        matchedTerms,
        snippet: wrapUntrusted(excerpt, { source: "document", file: doc.file }),
        warnings: scanForInjection(raw),
      });
    }

    scored.sort((left, right) => right.score - left.score || left.file.localeCompare(right.file));
    const total = scored.length;
    const hits = scored.slice(offset, offset + limit);
    const consumed = offset + hits.length;

    return {
      query: options.query,
      total,
      offset,
      limit,
      hits,
      nextOffset: consumed < total ? consumed : null,
      indexedFiles: this.docs.length,
      notice: UNTRUSTED_NOTICE,
      tookMs: Math.round((performance.now() - startedAt) * 100) / 100,
    };
  }
}
