// Runs the resume tests again with PostgreSQL behind them.
import { usePostgres } from "./postgres.ts";

await usePostgres();
await import("./resume.test.ts");
