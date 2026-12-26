import { test } from "node:test";
import { checkSavingAndReading } from "./db-checks.ts";
import { usePostgres } from "./postgres.ts";

await usePostgres();

test("saves and reads on PostgreSQL", checkSavingAndReading);
