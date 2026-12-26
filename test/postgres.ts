/** Runs a test file against PostgreSQL, using PGlite (PostgreSQL that runs inside Node) in place of a server. */
import { PGlite } from "@electric-sql/pglite";
import { PGLiteSocketServer } from "@electric-sql/pglite-socket";
import { after } from "node:test";
import { closeDatabase } from "../lib/connection.ts";

export async function usePostgres(): Promise<void> {
  const engine = await PGlite.create();
  const server = new PGLiteSocketServer({ db: engine, port: 0, host: "127.0.0.1" });
  await server.start();
  const [host, port] = server.getServerConn().split(":");
  Object.assign(process.env, {
    PGHOST: host,
    PGPORT: port,
    PGUSER: "postgres",
    PGPASSWORD: "postgres",
    PGDATABASE: "postgres",
    PGSSLMODE: "disable",
    // PGlite serves one connection at a time.
    PGPOOLSIZE: "1",
  });
  after(async () => {
    await closeDatabase();
    await server.stop();
    await engine.close();
  });
}
