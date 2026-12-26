// Runs the pagination tests again with PostgreSQL behind them.
import { usePostgres } from "./postgres.ts";

await usePostgres();
await import("./paging.test.ts");
