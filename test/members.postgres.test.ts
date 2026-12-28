// Runs the representative tests again with PostgreSQL behind them.
import { usePostgres } from "./postgres.ts";

await usePostgres();
await import("./members.test.ts");
