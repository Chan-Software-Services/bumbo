// What the activity log says of refused tool calls. Anything on this machine can make one, so they
// are not logged one by one: the first at once, and those of the hour after it in one line.
import { said } from "../updater/start.ts";
import type { Log } from "./activity.ts";
import type { Clock } from "./clock.ts";

const HOUR = 60 * 60_000;

export function refusedCalls(log: Log, clock: Clock) {
  /** The calls of the hour that is running which no line tells of yet. */
  let untold = 0;
  let cancel: (() => void) | undefined;
  let writing = Promise.resolve();

  function write(line: string, detail?: object): Promise<void> {
    writing = log("tool-refused", line, detail).catch((error) => {
      console.error(`Could not log the refused tool calls: ${said(error)}`);
    });
    return writing;
  }

  function hour(): void {
    cancel = clock.after(HOUR, async () => {
      cancel = undefined;
      if (untold === 0) return;
      const count = untold;
      untold = 0;
      hour();
      const calls = count === 1 ? "tool call" : "tool calls";
      const line = `Refused ${count} more ${calls} with no valid token in the last hour.`;
      await write(line, { count });
    });
  }

  return {
    async refused(): Promise<void> {
      if (cancel) {
        untold += 1;
        return;
      }
      hour();
      await write("Refused a tool call with no valid token.");
    },
    /** Ends the hour, dropping its count, and waits for a line being written. */
    async close(): Promise<void> {
      cancel?.();
      await writing;
    },
  };
}
