import type { Door } from "../door/port.ts";
import type { Home } from "../home/home.ts";
import type { Store } from "../store/store.ts";
import { firingState } from "../store/values.ts";
import { type Day, dayIn, timeIn, weekdayDay } from "../todo/dates.ts";
import { Refusal } from "../todo/refusal.ts";
import { openTodo } from "../todo/todo.ts";
import { type Log, tryPost } from "./activity.ts";
import type { Clock } from "./clock.ts";

/** How far the wall clock may run ahead of the monotonic one between two sweeps. */
const JUMP_THRESHOLD = 120_000;

const NOON = "12:00";

/** The meta key of the to-do's refusal that Daniel has been told of. */
const REFUSED = "todo_refusal";

export interface SweepDeps {
  store: Store;
  home: Home;
  door: Door;
  clock: Clock;
  log: Log;
}

/**
 * The sweep: each call fires every trigger that is due and has not fired for its period. The
 * `firings` table holds what has: `started` before a trigger acts, `done` after, so one that failed
 * or was cut short is tried again.
 */
export function sweeper({ store, home, door, clock, log }: SweepDeps): () => Promise<void> {
  const todo = openTodo(home, () => clock.now());
  const { db } = store;
  let last: { wall: number; monotonic: number } | undefined;

  async function fire(trigger: string, period: Day, act: () => Promise<string>): Promise<void> {
    const row = db
      .prepare("SELECT state FROM firings WHERE trigger = ? AND period = ?")
      .get(trigger, period);
    if (row && firingState(row.state) !== "started") return;
    try {
      if (!row) {
        db.prepare("INSERT INTO firings (trigger, period, state, at) VALUES (?, ?, ?, ?)").run(
          trigger,
          period,
          "started",
          clock.now().toISOString(),
        );
      }
      const line = await act();
      db.prepare("UPDATE firings SET state = ?, at = ? WHERE trigger = ? AND period = ?").run(
        "done",
        clock.now().toISOString(),
        trigger,
        period,
      );
      await log("firing", line, { trigger, period });
    } catch (error) {
      console.error(`The ${trigger} trigger failed: ${(error as Error).message}`);
      if (error instanceof Refusal) await tell(error.message);
    }
  }

  // Once for each thing wrong, however many sweeps and starts find it.
  async function tell(refusal: string): Promise<void> {
    if (store.meta.get(REFUSED) === refusal) return;
    if (await tryPost(door, "needsYou", refusal)) store.meta.set(REFUSED, refusal);
  }

  async function dayEnd(day: Day): Promise<string> {
    todo.endDay();
    store.meta.delete(REFUSED);
    return `Ran the day end for ${weekdayDay(day)}.`;
  }

  async function brief(day: Day, time: string): Promise<string> {
    const { briefTime } = home.settings;
    // A brief set for the afternoon is not late at its own time.
    const late = briefTime < NOON && time > NOON;
    const mark = late ? ` (late: Bumbo was down at ${briefTime})` : "";
    await door.post("brief", { text: `The brief for ${weekdayDay(day)}.${mark}` });
    return `Posted the brief for ${weekdayDay(day)}.`;
  }

  // How far the wall clock has jumped ahead since the sweep before this one.
  function jumped(): number {
    const now = { wall: clock.now().getTime(), monotonic: clock.monotonic() };
    const ahead = last ? now.wall - last.wall - (now.monotonic - last.monotonic) : 0;
    last = now;
    return ahead > JUMP_THRESHOLD ? ahead : 0;
  }

  return async () => {
    const ahead = jumped();
    if (ahead) {
      const minutes = Math.round(ahead / 60_000);
      await log(
        "clock-jump",
        `The clock jumped forward ${minutes} minutes, so this sweep fired nothing.`,
        { minutes },
      );
      return;
    }
    const now = clock.now();
    const { zone, briefTime } = home.settings;
    const day = dayIn(zone, now);
    const time = timeIn(zone, now);

    await fire("day-end", day, () => dayEnd(day));
    if (time >= briefTime) await fire("brief", day, () => brief(day, time));
  };
}
