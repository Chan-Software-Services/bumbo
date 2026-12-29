import type { ChannelName, Door } from "../door/port.ts";
import type { Store } from "../store/store.ts";
import type { Clock } from "./clock.ts";

const SHOWN_AS: Record<ChannelName, string> = {
  brief: "#brief",
  needsYou: "#needs-you",
  chat: "#chat",
  activity: "#activity",
};

/** Posts a line where a post that fails must not stop the work, and says whether it got there. */
export async function tryPost(door: Door, channel: ChannelName, text: string): Promise<boolean> {
  try {
    await door.post(channel, { text });
    return true;
  } catch (error) {
    console.error(`Could not post to ${SHOWN_AS[channel]}: ${(error as Error).message}`);
    return false;
  }
}

/** Writes what happened to the activity log and posts it as one line in `#activity`. */
export type Log = (kind: string, line: string, detail?: object) => Promise<void>;

export interface ActivityLog {
  /** For most: a post that is refused is lost, and the row is there. */
  log: Log;
  /** For what must reach Daniel: a post that is refused throws and leaves no row, to be told again. */
  report: Log;
}

export function activityLog(store: Store, door: Door, clock: Clock): ActivityLog {
  const insert = store.db.prepare("INSERT INTO activity (at, kind, detail) VALUES (?, ?, ?)");
  const write = (kind: string, detail: object) =>
    insert.run(clock.now().toISOString(), kind, JSON.stringify(detail));
  return {
    log: async (kind, line, detail = {}) => {
      write(kind, detail);
      // The row is the record, and what was logged has happened: it must not be done again.
      await tryPost(door, "activity", line);
    },
    report: async (kind, line, detail = {}) => {
      await door.post("activity", { text: line });
      write(kind, detail);
    },
  };
}
