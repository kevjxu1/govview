import type { Instrumentation } from "next";

export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const { startServerLogging } = await import("./lib/server-logging.ts");
    await startServerLogging();
    const { startSchedule } = await import("./lib/schedule.ts");
    startSchedule();
  }
}

export const onRequestError: Instrumentation.onRequestError = async (error, request, context) => {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const { logRequestError } = await import("./lib/server-logging.ts");
    logRequestError(error, request, context);
  }
};
