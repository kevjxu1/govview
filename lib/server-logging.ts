/** JSON lines for every request and server error. Started once by `instrumentation.ts`. */
import { randomUUID } from "node:crypto";
import { subscribe, unsubscribe } from "node:diagnostics_channel";
import type { IncomingHttpHeaders, IncomingMessage, ServerResponse } from "node:http";
import { pino } from "pino";
import { logDirectory, maintainLogs, openLogDestination, scheduleLogMaintenance } from "./log-files.ts";
import { errorCode, serverLog, setServerLog } from "./log.ts";

// Every page and API route, plus Next.js's scripts and styles. A test compares this with the app folder.
const ROUTES = [
  "/",
  "/roll-calls/[id]",
  "/members",
  "/members/[id]",
  "/api/roll-calls",
  "/api/members/[id]/votes",
  "/_next/static/[...path]",
];
const PATTERNS = ROUTES.map((route) => ({
  route,
  pattern: new RegExp(`^${route.replace(/\[\.\.\.\w+\]/g, ".+").replace(/\[\w+\]/g, "[^/]+")}$`),
}));

/** The raw URL is never logged, since it may hold secrets. */
export function routeTemplate(url = ""): string {
  const path = url.split("?", 1)[0]!;
  return PATTERNS.find(({ pattern }) => pattern.test(path))?.route ?? "unmatched";
}

// Keyed by the headers object, which is what Next.js hands to `onRequestError`.
const requestIds = new WeakMap<IncomingHttpHeaders, string>();

type HttpMessage = { request: IncomingMessage; response: ServerResponse };

/**
 * `next start` offers no hook around requests, so they are observed through Node's HTTP
 * diagnostics channels (experimental in Node.js). Returns a function that stops observing.
 */
function logRequests(): () => void {
  const seen = new WeakSet<IncomingMessage>();
  const describe = ({ request }: HttpMessage) => {
    const requestId = randomUUID();
    requestIds.set(request.headers, requestId);
    seen.add(request);
    return { requestId, method: request.method, route: routeTemplate(request.url) };
  };
  const onStart = (message: unknown) => {
    const http = message as HttpMessage;
    const started = performance.now();
    // Read now, because Next.js may rewrite the URL while handling the request.
    const fields = describe(http);
    const { response } = http;
    response.once("close", () => {
      const aborted = !response.writableFinished;
      serverLog()?.info(
        {
          ...fields,
          statusCode: aborted && !response.headersSent ? undefined : response.statusCode,
          latencyMs: Math.round((performance.now() - started) * 10) / 10,
        },
        aborted ? "request aborted" : "request completed",
      );
    });
  };
  // Requests that arrived while the server was still starting have no known start time.
  const onFinish = (message: unknown) => {
    const http = message as HttpMessage;
    if (seen.has(http.request)) return;
    serverLog()?.info({ ...describe(http), statusCode: http.response.statusCode }, "request completed");
  };
  subscribe("http.server.request.start", onStart);
  subscribe("http.server.response.finish", onFinish);
  return () => {
    unsubscribe("http.server.request.start", onStart);
    unsubscribe("http.server.response.finish", onFinish);
  };
}

export function logRequestError(
  error: unknown,
  request: { headers: object },
  context: { routePath: string; routeType: string },
): void {
  serverLog()?.error(
    {
      code: errorCode(error),
      requestId: requestIds.get(request.headers as IncomingHttpHeaders),
      route: context.routePath,
      step: context.routeType,
    },
    "request failed",
  );
}

function stopApp(error: unknown): void {
  console.error("Cannot write the server log. Stopping.", error);
  process.exit(1);
}

export async function startServerLogging(directory = logDirectory()) {
  const destination = await openLogDestination(directory, stopApp).catch((error) => {
    stopApp(error);
    throw error;
  });
  setServerLog(pino({}, destination.stream));
  const stopRequests = logRequests();
  const stopMaintenance = scheduleLogMaintenance(
    () => maintainLogs(directory, new Date(), destination.activeFile),
    (error) => serverLog()?.error({ code: errorCode(error), step: "log-maintenance" }, "log maintenance failed"),
  );
  return async function stop() {
    stopRequests();
    await stopMaintenance();
    setServerLog(undefined);
    await destination.close();
  };
}
