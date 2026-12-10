import { realpathSync, statSync } from "node:fs";
import path from "node:path";
import { StarterError } from "../errors.js";

/**
 * Path-traversal guard.
 *
 * Agent input never becomes a filesystem path directly. Everything the model
 * sends goes through `assertSafeRelativePath` first, and the resolved target is
 * checked against the real (symlink-free) documents root before it is opened.
 *
 * Blocked on purpose:
 *   - absolute paths, Windows drive letters and `~` home shortcuts
 *   - `..` segments, backslashes, NUL bytes and dot-files
 *   - any symlink whose real target leaves the root
 */

const MAX_RELATIVE_LENGTH = 512;

/** Characters that let a value change meaning when it reaches the OS layer. */
const CONTROL_CHARACTERS = /[\u0000-\u001F\u007F]/;

/**
 * Validates a caller-supplied path and returns it normalised with forward
 * slashes. Throws `BLOCKED_BY_POLICY` for escapes, `INVALID_INPUT` for junk.
 */
export function assertSafeRelativePath(requested: string): string {
  if (typeof requested !== "string") {
    throw new StarterError("INVALID_INPUT", "path must be a string.");
  }
  const value = requested.trim();
  if (value.length === 0) {
    throw new StarterError("INVALID_INPUT", "path must not be empty.");
  }
  if (value.length > MAX_RELATIVE_LENGTH) {
    throw new StarterError("BLOCKED_BY_POLICY", `path is longer than ${MAX_RELATIVE_LENGTH} characters.`);
  }
  if (CONTROL_CHARACTERS.test(value)) {
    throw new StarterError("BLOCKED_BY_POLICY", "path contains a control character.");
  }
  if (value.includes("\\")) {
    throw new StarterError("BLOCKED_BY_POLICY", "path must use forward slashes.");
  }
  if (path.isAbsolute(value) || /^[a-zA-Z]:/.test(value) || value.startsWith("~")) {
    throw new StarterError("BLOCKED_BY_POLICY", "path must be relative to the documents root.");
  }

  const segments = value.split("/").filter((segment) => segment.length > 0 && segment !== ".");
  if (segments.length === 0) {
    throw new StarterError("INVALID_INPUT", "path does not name a file.");
  }
  for (const segment of segments) {
    if (segment === "..") {
      throw new StarterError("BLOCKED_BY_POLICY", "path traversal ('..') is not allowed.");
    }
    if (segment.startsWith(".")) {
      throw new StarterError("BLOCKED_BY_POLICY", "hidden files and folders are not served.");
    }
  }
  return segments.join("/");
}

/** Same rules as `assertSafeRelativePath`, usable while walking a directory. */
export function isServableRelativePath(relative: string): boolean {
  try {
    assertSafeRelativePath(relative);
    return true;
  } catch {
    return false;
  }
}

/**
 * Resolves `requested` to an absolute path inside `root` and verifies that
 * both the path and its real target (after symlinks) stay under `root`.
 */
export function resolveInsideRoot(root: string, requested: string): string {
  const relative = assertSafeRelativePath(requested);

  let rootReal: string;
  try {
    rootReal = realpathSync(root);
  } catch {
    throw new StarterError("INVALID_CONFIG", `documents root cannot be read: ${root}`);
  }

  const candidate = path.resolve(rootReal, relative);
  if (!isInside(rootReal, candidate)) {
    throw new StarterError("BLOCKED_BY_POLICY", "path escapes the documents root.");
  }

  try {
    const real = realpathSync(candidate);
    if (!isInside(rootReal, real)) {
      throw new StarterError("BLOCKED_BY_POLICY", "path resolves outside the documents root through a link.");
    }
    if (!statSync(real).isFile()) {
      throw new StarterError("NOT_FOUND", "path is not a file.");
    }
    return real;
  } catch (error) {
    if (error instanceof StarterError) throw error;
    throw new StarterError("NOT_FOUND", `no document at "${relative}".`);
  }
}

function isInside(root: string, target: string): boolean {
  const relative = path.relative(root, target);
  return relative.length > 0 ? !relative.startsWith("..") && !path.isAbsolute(relative) : true;
}
