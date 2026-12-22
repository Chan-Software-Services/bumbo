import type { Door } from "../door/port.ts";
import type { Store } from "../store/store.ts";
import type { Clock } from "./clock.ts";

/** Writes what happened to the activity log and posts it as one line in `#activity`. */
export type Log = (kind: string, line: string, detail?: object) => Promise<void>;

export function activityLog(store: Store, door: Door, clock: Clock): Log {
  const insert = store.db.prepare("INSERT INTO activity (at, kind, detail) VALUES (?, ?, ?)");
  return async (kind, line, detail = {}) => {
    insert.run(clock.now().toISOString(), kind, JSON.stringify(detail));
    try {
      await door.post("activity", { text: line });
    } catch (error) {
      // The row is the record, and what was logged has happened: it must not be done again.
      console.error(`Could not post to #activity: ${(error as Error).message}`);
    }
  };
}
