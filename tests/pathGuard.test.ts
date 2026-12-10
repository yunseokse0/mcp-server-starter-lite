import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  assertSafeRelativePath,
  isServableRelativePath,
  resolveInsideRoot,
} from "../src/security/pathGuard.js";

const created: string[] = [];

function tempRoot(): string {
  const dir = mkdtempSync(path.join(tmpdir(), "lite-guard-"));
  created.push(dir);
  return dir;
}

/** Returns the StarterError code a call throws, or undefined if it throws nothing. */
function codeOf(run: () => unknown): string | undefined {
  try {
    run();
    return undefined;
  } catch (error) {
    return (error as { code?: string }).code ?? "UNKNOWN";
  }
}

afterEach(() => {
  while (created.length > 0) {
    const dir = created.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe("assertSafeRelativePath", () => {
  it("normalises harmless relative paths", () => {
    expect(assertSafeRelativePath("security.md")).toBe("security.md");
    expect(assertSafeRelativePath("./guides/./setup.md")).toBe("guides/setup.md");
    expect(assertSafeRelativePath("guides/")).toBe("guides");
    expect(assertSafeRelativePath("  notes/intro.md  ")).toBe("notes/intro.md");
  });

  it("refuses every escape shape with BLOCKED_BY_POLICY", () => {
    const escapes = [
      "../etc/passwd",
      "guides/../../secrets.md",
      "/etc/passwd",
      "C:\\Windows\\win.ini",
      "~/.ssh/id_rsa",
      "notes\\draft.md",
    ];
    for (const candidate of escapes) {
      expect(codeOf(() => assertSafeRelativePath(candidate)), candidate).toBe("BLOCKED_BY_POLICY");
    }
  });

  it("refuses hidden files, control characters and malformed input", () => {
    expect(codeOf(() => assertSafeRelativePath(".env"))).toBe("BLOCKED_BY_POLICY");
    expect(codeOf(() => assertSafeRelativePath("guides/.git/config"))).toBe("BLOCKED_BY_POLICY");
    expect(codeOf(() => assertSafeRelativePath("docs/\u0000.md"))).toBe("BLOCKED_BY_POLICY");
    expect(codeOf(() => assertSafeRelativePath("   "))).toBe("INVALID_INPUT");
    expect(codeOf(() => assertSafeRelativePath("x".repeat(600)))).toBe("BLOCKED_BY_POLICY");
    expect(isServableRelativePath(".secret.md")).toBe(false);
    expect(isServableRelativePath("guides/auth.md")).toBe(true);
  });
});

describe("resolveInsideRoot", () => {
  it("resolves only real files inside the root, including through symlinks", () => {
    const root = tempRoot();
    mkdirSync(path.join(root, "guides"));
    writeFileSync(path.join(root, "guides", "auth.md"), "# Auth\n");
    writeFileSync(path.join(root, "real.md"), "# Real\n");

    expect(resolveInsideRoot(root, "guides/auth.md")).toBe(path.join(root, "guides", "auth.md"));
    expect(codeOf(() => resolveInsideRoot(root, "../outside.md"))).toBe("BLOCKED_BY_POLICY");
    expect(codeOf(() => resolveInsideRoot(root, "guides/missing.md"))).toBe("NOT_FOUND");

    let escapeLinked = false;
    const outside = mkdtempSync(path.join(tmpdir(), "lite-outside-"));
    created.push(outside);
    try {
      writeFileSync(path.join(outside, "secret.md"), "# Not yours\n");
      symlinkSync(path.join(root, "real.md"), path.join(root, "inside-link.md"));
      symlinkSync(path.join(outside, "secret.md"), path.join(root, "escape.md"));
      escapeLinked = true;
    } catch {
      // A Windows shell without developer mode cannot create symlinks; the
      // string-level checks above still cover traversal.
    }

    expect(resolveInsideRoot(root, "inside-link.md")).toBe(path.join(root, "real.md"));
    if (escapeLinked) {
      expect(codeOf(() => resolveInsideRoot(root, "escape.md"))).toBe("BLOCKED_BY_POLICY");
    }
  });
});
