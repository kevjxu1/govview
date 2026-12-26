/** One interface over PostgreSQL (production) and SQLite (local testing). SQL uses `?` for parameters. */
import { mkdirSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import pg from "pg";
import { azureCredential, onAzure } from "./azure.ts";
import { codedError, errorCode, serverLog } from "./log.ts";
import { migrate, POSTGRES_SCHEMA } from "./schema.ts";

export type Query = (sql: string, params?: unknown[]) => Promise<any[]>;

export type Database = {
  query: Query;
  transaction: (work: (query: Query) => Promise<void>) => Promise<void>;
  close: () => Promise<void>;
};

const POSTGRES_SCOPE = "https://ossrdbms-aad.database.windows.net/.default";

function openSqlite(): Database {
  const file = process.env.GOVVIEW_DB ?? path.join(process.cwd(), "data", "govview.db");
  mkdirSync(path.dirname(file), { recursive: true });
  const sqlite = new DatabaseSync(file, { enableForeignKeyConstraints: true });
  sqlite.exec("PRAGMA busy_timeout = 5000; PRAGMA journal_mode = WAL;");
  migrate(sqlite);

  const run: Query = async (sql, params = []) =>
    sqlite
      .prepare(sql)
      .all(...(params as any[]))
      .map((row) => ({ ...row }));
  // There is only one connection, so nothing else may run in the middle of a transaction.
  let queue: Promise<unknown> = Promise.resolve();
  const inTurn = <T>(work: () => Promise<T>): Promise<T> => {
    const result = queue.then(work);
    queue = result.catch(() => {});
    return result;
  };
  return {
    query: (sql, params) => inTurn(() => run(sql, params)),
    transaction: (work) =>
      inTurn(async () => {
        sqlite.exec("BEGIN IMMEDIATE");
        try {
          await work(run);
          sqlite.exec("COMMIT");
        } catch (error) {
          sqlite.exec("ROLLBACK");
          throw error;
        }
      }),
    close: async () => sqlite.close(),
  };
}

const numbered = (sql: string) => {
  let index = 0;
  return sql.replace(/\?/g, () => `$${++index}`);
};

async function openPostgres(): Promise<Database> {
  // Host, user and database name come from the standard PGHOST, PGUSER and PGDATABASE variables.
  const pool = new pg.Pool({
    password: process.env.PGPASSWORD ?? (async () => (await azureCredential().getToken(POSTGRES_SCOPE))!.token),
    ssl: process.env.PGSSLMODE === "disable" ? false : { rejectUnauthorized: true },
    max: Number(process.env.PGPOOLSIZE ?? 5),
    connectionTimeoutMillis: 30_000,
    allowExitOnIdle: true,
  });
  pool.on("error", (error) => {
    const log = serverLog();
    if (log) log.error({ code: errorCode(error), step: "database" }, "database connection lost");
    else console.error("Database connection lost:", error.message);
  });

  const runner =
    (client: pg.Pool | pg.PoolClient): Query =>
    async (sql, params = []) =>
      (await client.query(numbered(sql), params)).rows;

  const transaction: Database["transaction"] = async (work) => {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await work(runner(client));
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {});
      throw error;
    } finally {
      client.release();
    }
  };

  try {
    await transaction(async (query) => {
      // Stops two copies of the app creating the tables at the same moment.
      await query("SELECT pg_advisory_xact_lock(1)");
      for (const statement of POSTGRES_SCHEMA.split(";").filter((s) => s.trim())) {
        // Unlike tables, "CREATE INDEX IF NOT EXISTS" fails for anyone but the table's owner, so check first.
        const index = statement.match(/CREATE INDEX IF NOT EXISTS (\w+)/)?.[1];
        if (index && (await query("SELECT to_regclass(?) AS found", [index]))[0].found) continue;
        await query(statement);
      }
    });
  } catch (error) {
    await pool.end();
    throw error;
  }
  return { query: runner(pool), transaction, close: () => pool.end() };
}

async function open(): Promise<Database> {
  if (process.env.PGHOST) return openPostgres();
  if (onAzure()) throw codedError("PGHOST_NOT_SET", "PGHOST is not set. SQLite is for local testing only.");
  return openSqlite();
}

// Shared through globalThis because Next.js loads separate copies of this file for pages and the schedule.
const shared = globalThis as { govviewDatabase?: Promise<Database> };

export function database(): Promise<Database> {
  shared.govviewDatabase ??= open().catch((error) => {
    shared.govviewDatabase = undefined;
    throw error;
  });
  return shared.govviewDatabase;
}

export async function closeDatabase(): Promise<void> {
  const opened = shared.govviewDatabase;
  shared.govviewDatabase = undefined;
  await (await opened)?.close();
}
