// Runs the backfill tests again with PostgreSQL behind them.
import { usePostgres } from "./postgres.ts";

await usePostgres();
await import("./backfill.test.ts");
