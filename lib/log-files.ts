/** Daily log files: plain for 0-6 days, `.tar.gz` from day 7, deleted at day 30. Ages use UTC filename dates. */
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdir, readdir, rename, rm } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import { finished } from "node:stream/promises";
import { createStream } from "rotating-file-stream";
import { create } from "tar";

const DAY = 24 * 60 * 60 * 1000;
const UUID = "[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}";
// Only names this module creates, so unrelated files are never touched.
const LOG_FILE = new RegExp(`^govview-(\\d{4}-\\d{2}-\\d{2})-${UUID}-\\d+\\.jsonl(?:\\.tar\\.gz(?:\\.tmp-${UUID})?)?$`);
const utcDate = (date: Date) => date.toISOString().slice(0, 10);
const midnight = (date: string) => Date.parse(`${date}T00:00:00.000Z`);

export const logDirectory = () => resolve(/* turbopackIgnore: true */ process.env.LOG_DIR || ".local/logs");

export async function openLogDestination(directory: string, onError: (error: Error) => void) {
  await mkdir(directory, { recursive: true, mode: 0o700 });
  // A new ID for every start, so two processes never share a file.
  const startupId = randomUUID();
  const stream = createStream(
    (period) =>
      period ? `govview-${utcDate(period.time)}-${startupId}-${period.index}.jsonl` : `govview-${startupId}.active`,
    { path: directory, interval: "1d", intervalBoundary: true, intervalUTC: true, immutable: true, mode: 0o600 },
  );
  let activeFile: string | undefined;
  stream.on("open", (path) => (activeFile = basename(path)));
  stream.on("error", onError);
  await once(stream, "open");
  return {
    stream,
    activeFile: () => activeFile,
    async close() {
      const done = finished(stream, { cleanup: true });
      stream.end();
      await done;
    },
  };
}

/** Safe to run again after a failure or downtime: it handles every file that is due. */
export async function maintainLogs(
  directory: string,
  now = new Date(),
  activeFile: () => string | undefined = () => undefined,
) {
  const today = midnight(utcDate(now));
  const entries = await readdir(directory, { withFileTypes: true }).catch((error) => {
    if (error.code === "ENOENT") return [];
    throw error;
  });
  const dated = entries.flatMap((entry) => {
    const date = entry.isFile() ? LOG_FILE.exec(entry.name)?.[1] : undefined;
    if (!date) return [];
    const time = midnight(date);
    if (!Number.isFinite(time) || utcDate(new Date(time)) !== date) return [];
    return [{ name: entry.name, age: (today - time) / DAY }];
  });
  const errors: unknown[] = [];
  let archived = 0;
  let expired = 0;
  for (const { name, age } of dated) {
    if (age < 7 || name === activeFile()) continue;
    try {
      if (age >= 30) {
        await rm(join(directory, name), { force: true });
        expired++;
      } else if (name.endsWith(".jsonl")) {
        await archiveLog(directory, name);
        archived++;
      }
    } catch (error) {
      errors.push(error);
    }
  }
  if (errors.length) throw new AggregateError(errors, "Log maintenance could not process every eligible file.");
  return { archived, expired };
}

async function archiveLog(directory: string, name: string): Promise<void> {
  const archive = join(directory, `${name}.tar.gz`);
  const temporary = `${archive}.tmp-${randomUUID()}`;
  try {
    await create({ cwd: directory, file: temporary, gzip: true, strict: true, mode: 0o600 }, [name]);
    await rename(temporary, archive);
  } finally {
    await rm(temporary, { force: true });
  }
  await rm(join(directory, name), { force: true });
}

/** Runs now and then daily at 00:05 UTC. Returns a function that stops it. */
export function scheduleLogMaintenance(run: () => Promise<unknown>, onError: (error: unknown) => void) {
  let stopped = false;
  let timer: NodeJS.Timeout | undefined;
  async function cycle(): Promise<void> {
    try {
      await run();
    } catch (error) {
      onError(error);
    }
    if (stopped) return;
    const now = new Date();
    const next = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1, 0, 5);
    timer = setTimeout(() => (running = cycle()), next - now.getTime()).unref();
  }
  let running = cycle();
  return async () => {
    stopped = true;
    clearTimeout(timer);
    await running;
  };
}
