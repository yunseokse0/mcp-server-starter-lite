/**
 * One error shape for the whole server. Handlers throw `StarterError`; the
 * tool wrapper turns it into a stable JSON payload for the agent, so an MCP
 * client always gets `{ error: { code, message } }` and never a stack trace.
 */

export type ErrorCode = "INVALID_INPUT" | "BLOCKED_BY_POLICY" | "NOT_FOUND" | "INVALID_CONFIG" | "INTERNAL";

export class StarterError extends Error {
  readonly code: ErrorCode;

  constructor(code: ErrorCode, message: string) {
    super(message);
    this.name = "StarterError";
    this.code = code;
  }
}

export function isStarterError(value: unknown): value is StarterError {
  return value instanceof StarterError;
}

export interface ErrorPayload {
  error: {
    code: ErrorCode;
    message: string;
  };
}

/** Collapses unknown throws to a generic message: internals stay server-side. */
export function toErrorPayload(error: unknown): ErrorPayload {
  if (isStarterError(error)) {
    return { error: { code: error.code, message: error.message } };
  }
  return { error: { code: "INTERNAL", message: "The tool failed inside the server. See the server log." } };
}
