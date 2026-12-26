import { logDirectory, maintainLogs } from "../lib/log-files.ts";

try {
  const { archived, expired } = await maintainLogs(logDirectory());
  console.log(`Logs archived: ${archived}. Expired files removed: ${expired}.`);
} catch (error) {
  console.error(error);
  process.exitCode = 1;
}
