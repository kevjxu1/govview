import { refresh } from "../lib/refresh.ts";

const { added, checked, errors } = await refresh(console.log);
console.log(`Fetched ${added} new roll calls and checked summaries for ${checked}.`);
if (errors.length) {
  console.error(errors.join("\n"));
  process.exitCode = 1;
}
