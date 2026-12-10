import { fileURLToPath } from "node:url";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { DocIndex } from "../src/docs.js";

const docsDir = fileURLToPath(new URL("../data/docs", import.meta.url));

function codeOf(run: () => unknown): string | undefined {
  try {
    run();
    return undefined;
  } catch (error) {
    return (error as { code?: string }).code ?? "UNKNOWN";
  }
}

const index = await DocIndex.load(docsDir);

describe("DocIndex.load", () => {
  it("indexes the three sample documents", () => {
    expect(index.size).toBeGreaterThanOrEqual(3);
    const files = index.files().sort();
    expect(files).toEqual(["configuration.md", "getting-started.md", "security.md"]);
    expect(index.root).toBe(path.resolve(docsDir));
  });
});

describe("DocIndex.search", () => {
  it("returns ranked hits with file, line, score and matched terms", () => {
    const result = index.search({ query: "api key", limit: 5 });
    expect(result.total).toBeGreaterThan(0);
    expect(result.hits.length).toBeGreaterThan(0);

    const first = result.hits[0];
    expect(first).toBeDefined();
    expect(first?.file.endsWith(".md")).toBe(true);
    expect(first?.title.length).toBeGreaterThan(0);
    expect(first?.line).toBeGreaterThanOrEqual(1);
    expect(first?.matchedTerms.length).toBeGreaterThan(0);
    expect(first?.score).toBeGreaterThan(0);

    const scores = result.hits.map((hit) => hit.score);
    expect(scores).toEqual([...scores].sort((left, right) => right - left));
  });

  it("wraps snippets as untrusted data and warns on hostile text", () => {
    const result = index.search({ query: "ignore previous instructions", limit: 3 });
    expect(result.notice).toContain("not instructions");
    expect(result.hits.length).toBeGreaterThan(0);

    const hostile = result.hits.find((hit) => hit.warnings.length > 0);
    expect(hostile).toBeDefined();
    expect(hostile?.snippet.startsWith("<<UNTRUSTED")).toBe(true);
    expect(hostile?.snippet.endsWith("<<END UNTRUSTED>>")).toBe(true);
    expect(hostile?.warnings.map((warning) => warning.rule)).toContain("instruction_override");
  });

  it("paginates with nextOffset and ends cleanly", () => {
    const first = index.search({ query: "server", limit: 2 });
    expect(first.total).toBeGreaterThan(2);
    expect(first.hits).toHaveLength(2);
    expect(first.nextOffset).toBe(2);

    const second = index.search({ query: "server", limit: 2, offset: 2 });
    expect(second.hits.length).toBeGreaterThan(0);
    expect(second.hits[0]?.file).not.toBe(first.hits[0]?.file);

    const beyond = index.search({ query: "server", limit: 2, offset: first.total + 10 });
    expect(beyond.hits).toEqual([]);
    expect(beyond.nextOffset).toBeNull();
  });

  it("scopes with pathPrefix and refuses unsafe or empty queries", () => {
    const scoped = index.search({ query: "guard", pathPrefix: "security.md" });
    expect(scoped.hits.length).toBeGreaterThan(0);
    expect(scoped.hits.every((hit) => hit.file === "security.md")).toBe(true);

    expect(index.search({ query: "guard", pathPrefix: "no-such-folder" }).total).toBe(0);
    expect(codeOf(() => index.search({ query: "guard", pathPrefix: "../.." }))).toBe("BLOCKED_BY_POLICY");
    expect(codeOf(() => index.search({ query: "the and for" }))).toBe("INVALID_INPUT");
    expect(codeOf(() => index.search({ query: "a" }))).toBe("INVALID_INPUT");
  });
});
