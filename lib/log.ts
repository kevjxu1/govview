/** What the rest of the app needs to log. `server-logging.ts` sets up the files. */
import type { Logger } from "pino";

// Shared through globalThis because Next.js loads separate copies of this file.
const shared = globalThis as { govviewLog?: Logger };

/** Undefined outside the server, such as in command-line scripts, which print to the screen instead. */
export const serverLog = () => shared.govviewLog;

export function setServerLog(log: Logger | undefined): void {
  shared.govviewLog = log;
}

export const codedError = (code: string, message: string) => Object.assign(new Error(message), { code });

const CODE = /^[A-Z0-9_]+$/;

/** The only part of an error that is logged: messages and stacks may hold request data or secrets. */
export function errorCode(error: unknown, depth = 0): string {
  const { code, status, cause, errors, name } = (error ?? {}) as Record<string, unknown>;
  if (typeof code === "string" && CODE.test(code)) return code;
  // Errors from the AI client carry the HTTP status.
  if (Number.isInteger(status)) return `HTTP_${status}`;
  const inner = cause ?? (Array.isArray(errors) ? errors[0] : undefined);
  if (inner && depth < 3) return errorCode(inner, depth + 1);
  // Otherwise the kind of error, such as TYPE_ERROR.
  if (typeof name === "string" && /^[A-Za-z]+Error$/.test(name) && name !== "Error") {
    return name.replace(/([a-z])([A-Z])/g, "$1_$2").toUpperCase();
  }
  return "UNKNOWN";
}
