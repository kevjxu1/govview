/**
 * One-time load of a whole Congress, run as the Azure job in infra/main.bicep (see infra/README.md).
 * BACKFILL_CONGRESS and BACKFILL_MAX_DOLLARS change the defaults of 119 and 25.
 */
import { backfill } from "../lib/backfill.ts";
import { closeDatabase } from "../lib/connection.ts";
import { errorCode } from "../lib/log.ts";

try {
  const result = await backfill({
    congress: Number(process.env.BACKFILL_CONGRESS || 119),
    maxDollars: Number(process.env.BACKFILL_MAX_DOLLARS || 25),
  });
  console.log(
    `Saved ${result.saved} roll calls and checked ${result.summarized}. ` +
      `$${result.spent.toFixed(2)} spent in all. Failed: ${result.failed.length}.`,
  );
  if (result.stopped === "spending") console.log("Stopped at the spending limit.");
  if (result.stopped === "amendment-texts") console.log("Too few amendment texts, so amendments were skipped.");
  // A failed exit makes the Azure job try again, which only redoes what is left.
  if (result.failed.length) process.exitCode = 1;
} catch (error) {
  console.error(`Backfill stopped: ${errorCode(error)}`);
  process.exitCode = 1;
} finally {
  await closeDatabase();
}
