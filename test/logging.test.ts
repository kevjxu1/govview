import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readdir, readFile, rm, rmdir, writeFile } from "node:fs/promises";
import { createServer, request } from "node:http";
import type { RequestListener, Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, mock, test } from "node:test";
import type { TestContext } from "node:test";
import { promisify } from "node:util";
import { extract } from "tar";
import { maintainLogs, openLogDestination, scheduleLogMaintenance } from "../lib/log-files.ts";
import { codedError, errorCode, serverLog } from "../lib/log.ts";
import { logRequestError, routeTemplate, startServerLogging } from "../lib/server-logging.ts";

const DAY = 24 * 60 * 60 * 1000;
const name = (date: string) => `govview-${date}-11111111-2222-4333-8444-555555555555-1.jsonl`;
const line = '{"msg":"example"}\n';
let root: string;

before(async () => {
  root = await mkdtemp(join(tmpdir(), "govview-logs-"));
});
after(() => rm(root, { recursive: true, force: true }));

const folder = () => mkdtemp(join(root, "case-"));

const write = (stream: NodeJS.WritableStream, data: string) =>
  new Promise<void>((resolve, reject) => stream.write(data, (error) => (error ? reject(error) : resolve())));

async function listen(t: TestContext, handler: RequestListener): Promise<{ server: Server; port: number }> {
  const server = createServer(handler).listen(0, "127.0.0.1");
  t.after(() => server.close());
  await once(server, "listening");
  return { server, port: (server.address() as AddressInfo).port };
}

async function entries(directory: string) {
  const files = (await readdir(directory)).filter((file) => file.endsWith(".jsonl"));
  const text = (await Promise.all(files.map((file) => readFile(join(directory, file), "utf8")))).join("");
  return { text, lines: text.split("\n").filter(Boolean).map((entry) => JSON.parse(entry)) };
}

test("starts a new uncompressed file at midnight UTC, separate for each process", async () => {
  const directory = await folder();
  mock.timers.enable({ apis: ["Date", "setTimeout"], now: Date.parse("2026-01-31T23:59:59Z") });
  try {
    const onError = mock.fn();
    const logs = await openLogDestination(directory, onError);
    const other = await openLogDestination(directory, onError);
    const first = logs.activeFile()!;
    assert.match(first, /^govview-2026-01-31-[0-9a-f-]{36}-\d+\.jsonl$/);
    assert.notEqual(other.activeFile(), first);
    await write(logs.stream, '{"day":1}\n');
    const opened = once(logs.stream, "open");
    mock.timers.tick(1500);
    await opened;
    const second = logs.activeFile()!;
    await write(logs.stream, '{"day":2}\n');
    await Promise.all([logs.close(), other.close()]);
    assert.equal(second, first.replace("2026-01-31", "2026-02-01"));
    assert.equal(await readFile(join(directory, first), "utf8"), '{"day":1}\n');
    assert.equal(await readFile(join(directory, second), "utf8"), '{"day":2}\n');
    assert.equal(onError.mock.callCount(), 0);
  } finally {
    mock.timers.reset();
  }
});

test("archives from day 7 and deletes at day 30, using the date in the name", async () => {
  const directory = await folder();
  const today = name("2026-01-31");
  const six = name("2026-01-25");
  const seven = name("2026-01-24");
  const twentyNine = name("2026-01-02");
  const thirty = name("2026-01-01");
  const oldArchive = `${name("2025-12-31")}.tar.gz`;
  const leftover = `${name("2025-12-30")}.tar.gz.tmp-11111111-2222-4333-8444-555555555555`;
  const active = name("2026-01-23");
  const oldActive = name("2025-12-01");
  const unrelated = ["notes.log", "flashcards-2025-01-01.jsonl", name("2026-02-31"), name("2026-02-01")];
  for (const file of [today, six, seven, twentyNine, thirty, oldArchive, leftover, active, ...unrelated]) {
    await writeFile(join(directory, file), line);
  }
  const sweep = (date: string, current = active) =>
    maintainLogs(directory, new Date(date), () => current);

  assert.deepEqual(await sweep("2026-01-31T00:05:00Z"), { archived: 2, expired: 3 });
  const kept = [today, six, `${seven}.tar.gz`, `${twentyNine}.tar.gz`, active, ...unrelated];
  assert.deepEqual((await readdir(directory)).sort(), kept.sort());
  assert.deepEqual(await sweep("2026-01-31T23:59:00Z"), { archived: 0, expired: 0 });

  const unpacked = join(directory, "unpacked");
  await mkdir(unpacked);
  await extract({ cwd: unpacked, file: join(directory, `${seven}.tar.gz`), strict: true });
  assert.equal(await readFile(join(unpacked, seven), "utf8"), line);

  // Catches up after downtime.
  await writeFile(join(directory, oldActive), line);
  assert.deepEqual(await sweep("2026-03-15T00:05:00Z", oldActive), { archived: 0, expired: 6 });
  assert.ok(existsSync(join(directory, oldActive)));
  assert.ok(existsSync(join(directory, "notes.log")));
});

test("keeps the original log if the archive cannot be published, and succeeds on retry", async () => {
  const directory = await folder();
  const file = name("2026-01-24");
  const archive = join(directory, `${file}.tar.gz`);
  await writeFile(join(directory, file), line);
  await mkdir(archive);
  const now = new Date("2026-01-31T00:05:00Z");

  await assert.rejects(maintainLogs(directory, now), AggregateError);
  assert.equal(await readFile(join(directory, file), "utf8"), line);
  assert.deepEqual((await readdir(directory)).sort(), [file, `${file}.tar.gz`]);

  await rmdir(archive);
  assert.deepEqual(await maintainLogs(directory, now), { archived: 1, expired: 0 });
  assert.deepEqual(await readdir(directory), [`${file}.tar.gz`]);
});

test("runs maintenance at startup and daily at 00:05 UTC until stopped", async () => {
  mock.timers.enable({ apis: ["Date", "setTimeout"], now: Date.parse("2026-01-30T23:59:00Z") });
  try {
    const run = mock.fn(async () => {});
    const stop = scheduleLogMaintenance(run, () => assert.fail("maintenance failed"));
    const settle = () => new Promise((resolve) => setImmediate(resolve));
    await settle();
    assert.equal(run.mock.callCount(), 1);
    mock.timers.tick(6 * 60_000 - 1);
    assert.equal(run.mock.callCount(), 1);
    mock.timers.tick(1);
    assert.equal(run.mock.callCount(), 2);
    await settle();
    mock.timers.tick(DAY);
    assert.equal(run.mock.callCount(), 3);
    await stop();
    mock.timers.tick(DAY);
    assert.equal(run.mock.callCount(), 3);
  } finally {
    mock.timers.reset();
  }
});

test("logs each request of a real HTTP server without URLs, headers or client IDs", async (t) => {
  const directory = await folder();
  const { port } = await listen(t, (req, res) => {
    if (req.url?.startsWith("/api/roll-calls")) {
      req.url = "/rewritten";
      logRequestError(codedError("HTTP_500", "secret-message"), req, { routePath: "/api/roll-calls", routeType: "route" });
      res.statusCode = 500;
    } else if (req.url === "/nothing") {
      res.statusCode = 404;
    }
    req.resume().on("end", () => res.end("ok"));
  });
  const stop = await startServerLogging(directory);
  const send = async (path: string, init?: RequestInit) => {
    await (await fetch(`http://127.0.0.1:${port}${path}`, init)).text();
  };
  await send("/api/roll-calls?cursor=secret-query", {
    method: "POST",
    headers: { "x-request-id": "secret-id", authorization: "Bearer secret-token", cookie: "secret-cookie" },
    body: "secret-body",
  });
  await send("/roll-calls/2026-house-1?x=secret-query");
  await send("/nothing");
  await new Promise((resolve) => setImmediate(resolve));
  await stop();

  const { text, lines } = await entries(directory);
  assert.doesNotMatch(text, /secret|rewritten|2026-house-1|stack/);
  const requests = lines.filter((entry) => entry.msg === "request completed");
  assert.deepEqual(
    requests.map(({ method, route, statusCode }) => [method, route, statusCode]),
    [["POST", "/api/roll-calls", 500], ["GET", "/roll-calls/[id]", 200], ["GET", "unmatched", 404]],
  );
  for (const entry of requests) {
    assert.match(entry.requestId, /^[0-9a-f-]{36}$/);
    assert.equal(typeof entry.latencyMs, "number");
  }
  assert.equal(new Set(requests.map((entry) => entry.requestId)).size, 3);
  const failure = lines.find((entry) => entry.msg === "request failed");
  assert.equal(failure.code, "HTTP_500");
  assert.equal(failure.requestId, requests[0].requestId);
  assert.equal(serverLog(), undefined);
});

test("logs aborted requests and requests that arrived before logging started", async (t) => {
  const directory = await folder();
  const responses: (() => void)[] = [];
  let arrived = () => {};
  const { port } = await listen(t, (_req, res) => {
    responses.push(() => res.end());
    arrived();
  });
  const next = () => new Promise<void>((resolve) => (arrived = resolve));

  let waiting = next();
  const early = fetch(`http://127.0.0.1:${port}/`);
  await waiting;
  const stop = await startServerLogging(directory);
  responses[0]!();
  await (await early).text();

  waiting = next();
  const aborted = request({ port, host: "127.0.0.1", path: "/api/roll-calls" }).on("error", () => {});
  aborted.end();
  await waiting;
  aborted.destroy();
  await new Promise((resolve) => setTimeout(resolve, 100));
  await stop();

  const { lines } = await entries(directory);
  assert.deepEqual(
    lines.filter((entry) => entry.route).map(({ msg, route, statusCode }) => [msg, route, statusCode]),
    [["request completed", "/", 200], ["request aborted", "/api/roll-calls", undefined]],
  );
});

test("has a route template for every page and API route", async () => {
  const files = await readdir(new URL("../app", import.meta.url), { recursive: true });
  const routes = files
    .map((file) => file.replaceAll("\\", "/"))
    .filter((file) => /(^|\/)(page|route)\.tsx?$/.test(file))
    .map((file) => `/${file.replace(/\/?(page|route)\.tsx?$/, "")}`);
  assert.ok(routes.length >= 3);
  for (const route of routes) assert.equal(routeTemplate(route.replace(/\[\w+\]/g, "value")), route);
  assert.equal(routeTemplate("/_next/static/chunks/app.js"), "/_next/static/[...path]");
  assert.equal(routeTemplate("/roll-calls/1/extra"), "unmatched");
  assert.equal(routeTemplate("http://example.com/?token=secret"), "unmatched");
});

test("reduces errors to a code", () => {
  const cases: [unknown, string][] = [
    [codedError("NOT_HOUSE_VOTE", "secret"), "NOT_HOUSE_VOTE"],
    [Object.assign(new Error("secret"), { status: 429, code: "rate_limit_exceeded" }), "HTTP_429"],
    [new TypeError("fetch failed", { cause: Object.assign(new Error("secret"), { code: "ENOTFOUND" }) }), "ENOTFOUND"],
    [new AggregateError([Object.assign(new Error("secret"), { code: "EPERM" })]), "EPERM"],
    [new DOMException("secret", "TimeoutError"), "TIMEOUT_ERROR"],
    [new TypeError("secret"), "TYPE_ERROR"],
    [new Error("secret"), "UNKNOWN"],
    ["secret", "UNKNOWN"],
  ];
  for (const [error, code] of cases) assert.equal(errorCode(error), code);
});

test("stops the process when a log write fails", async () => {
  const directory = await folder();
  // Closing the file underneath the stream makes the next write fail.
  const url = (file: string) => JSON.stringify(new URL(file, import.meta.url).href);
  const script = `
    import { pino } from "pino";
    import { serverLog } from ${url("../lib/log.ts")};
    import { startServerLogging } from ${url("../lib/server-logging.ts")};
    await startServerLogging(process.argv[1]);
    await serverLog()[pino.symbols.streamSym].handle.close();
    serverLog().info("lost");
    setTimeout(() => process.exit(0), 5000);
  `;
  await assert.rejects(
    promisify(execFile)(process.execPath, ["--input-type=module", "-e", script, directory]),
    (error: { code: number; stderr: string }) => error.code === 1 && /Cannot write the server log/.test(error.stderr),
  );
});
