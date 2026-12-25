import { refresh } from "../lib/refresh.ts";

const { count, errors } = await refresh();
console.log(`Refreshed ${count} votes.`);
if (errors.length) {
  console.error(errors.join("\n"));
  process.exitCode = 1;
}
