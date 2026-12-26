// What the activity log says of what was refused: tool calls, and requests from people who are not
// Daniel. Anything on this machine can make the one, and anyone in the server the other, so neither
// is logged one by one: the first at once, and those of the hour after it in one line. Each kind has
// a count of its own.
import { said } from "../updater/start.ts";
import type { Log } from "./activity.ts";
import type { Clock } from "./clock.ts";

const HOUR = 60 * 60_000;

export type Refusals = ReturnType<typeof refusals>;

/** One kind of refusal, by the hour. `more` is the line for those that no line has told of. */
function hourly(log: Log, clock: Clock, kind: string, more: (count: number) => string) {
  /** The refusals of the hour that is running which no line tells of yet. */
  let untold = 0;
  let cancel: (() => void) | undefined;
  let writing = Promise.resolve();

  function write(line: string, detail?: object): Promise<void> {
    writing = log(kind, line, detail).catch((error) => {
      console.error(`Could not log what was refused: ${said(error)}`);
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
      await write(more(count), { count });
    });
  }

  return {
    async refused(line: string, detail?: object): Promise<void> {
      if (cancel) {
        untold += 1;
        return;
      }
      hour();
      await write(line, detail);
    },
    /** Ends the hour, dropping its count, and waits for a line being written. */
    async close(): Promise<void> {
      cancel?.();
      await writing;
    },
  };
}

export function refusals(log: Log, clock: Clock) {
  const calls = hourly(log, clock, "tool-refused", (count) => {
    const what = count === 1 ? "tool call" : "tool calls";
    return `Refused ${count} more ${what} with no valid token in the last hour.`;
  });
  const strangers = hourly(log, clock, "refused", (count) => {
    const what = count === 1 ? "request" : "requests";
    return `Refused ${count} more ${what} from people who are not Daniel in the last hour.`;
  });
  return {
    toolCall: () => calls.refused("Refused a tool call with no valid token."),
    /** `what` is what was tried, as the line names it. */
    stranger: (what: string, userId: string) =>
      strangers.refused(`Refused ${what} from someone who is not Daniel.`, { userId }),
    async close(): Promise<void> {
      await Promise.all([calls.close(), strangers.close()]);
    },
  };
}
