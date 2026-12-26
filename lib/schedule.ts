import { getMeta } from "./db.ts";
import { refresh } from "./refresh.ts";

const EVERY = 12 * 60 * 60 * 1000;
const CHECK = 15 * 60 * 1000;

const state = globalThis as { govviewSchedule?: NodeJS.Timeout };

/** Checking often, rather than sleeping 12 hours, also catches up after the computer has been asleep. */
export function startSchedule(): void {
  if (state.govviewSchedule) return;
  const refreshIfDue = async () => {
    try {
      const last = await getMeta("last_refresh");
      if (last && Date.now() - Date.parse(last) < EVERY) return;
      const { errors } = await refresh();
      errors.forEach((e) => console.error(e));
    } catch (error) {
      console.error("Refresh failed:", error);
    }
  };
  state.govviewSchedule = setInterval(refreshIfDue, CHECK);
  void refreshIfDue();
}
