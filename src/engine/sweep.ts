import { type CardSubject, parseSubject, subjectText } from "../brief/ids.ts";
import type { Door } from "../door/port.ts";
import type { Home } from "../home/home.ts";
import type { Store } from "../store/store.ts";
import { firingState } from "../store/values.ts";
import { type Day, dayIn, timeIn, weekdayDay } from "../todo/dates.ts";
import { Refusal } from "../todo/refusal.ts";
import { threeDayItems } from "../todo/rules.ts";
import type { Todo } from "../todo/todo.ts";
import { type Log, tryPost } from "./activity.ts";
import type { Board } from "./board.ts";
import type { Clock } from "./clock.ts";
import type { Pinger } from "./ping.ts";
import { pruneSessions, type SessionPaths } from "./prune.ts";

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
  /** When this start of the engine came, by the clock as it reads now. */
  startedAt: () => Date;
  log: Log;
  todo: Todo;
  board: Board;
  pings: Pinger;
  /** Tries again to take in what Daniel wrote, when that failed. */
  catchUp: () => Promise<void>;
  sessions: SessionPaths;
}

/**
 * The sweep: each call fires every trigger that is due and has not fired for its period. The
 * `firings` table holds what has: `started` before a trigger acts, `done` after, so one that failed
 * or was cut short is tried again. It also prunes old sessions, at the first call and once a day.
 */
export function sweeper(deps: SweepDeps): () => Promise<void> {
  const { store, home, door, clock, startedAt, log, todo, board, pings, catchUp, sessions } = deps;
  const { db } = store;
  let last: { wall: number; monotonic: number } | undefined;
  // The day of the last prune, which needs no row: deleting again deletes nothing more.
  let pruned: Day | undefined;

  // What fails is logged and tried again by a later sweep, and a to-do that cannot be read is told.
  async function attempt(what: string, work: () => Promise<void>): Promise<void> {
    try {
      await work();
    } catch (error) {
      console.error(`${what} failed: ${(error as Error).message}`);
      if (error instanceof Refusal) await tell(error.message);
    }
  }

  /**
   * Fires a trigger unless it has for this period, and says whether it now has. `act` returns the
   * line for the log, and `retry` tells it that an earlier try was begun and not finished.
   */
  async function fire(
    trigger: string,
    period: string,
    act: (retry: boolean) => Promise<string>,
  ): Promise<boolean> {
    const row = db
      .prepare("SELECT state FROM firings WHERE trigger = ? AND period = ?")
      .get(trigger, period);
    if (row && firingState(row.state) !== "started") return true;
    let fired = false;
    await attempt(`The ${trigger} trigger`, async () => {
      if (!row) {
        db.prepare("INSERT INTO firings (trigger, period, state, at) VALUES (?, ?, ?, ?)").run(
          trigger,
          period,
          "started",
          clock.now().toISOString(),
        );
      }
      const line = await act(row !== undefined);
      db.prepare("UPDATE firings SET state = ?, at = ? WHERE trigger = ? AND period = ?").run(
        "done",
        clock.now().toISOString(),
        trigger,
        period,
      );
      fired = true;
      await log("firing", line, { trigger, period });
    });
    return fired;
  }

  // Once for each thing wrong, however many sweeps and starts find it.
  async function tell(refusal: string): Promise<void> {
    if (store.meta.get(REFUSED) === refusal) return;
    if (await tryPost(door, "needsYou", refusal)) store.meta.set(REFUSED, refusal);
  }

  async function dayEnd(day: Day): Promise<string> {
    todo.endDay();
    store.meta.delete(REFUSED);
    // A card that cannot be edited is tried again later, and the day ends all the same.
    await attempt("Updating the cards", () => board.refresh());
    return `Ran the day end for ${weekdayDay(day)}.`;
  }

  // The line that marks a brief sent late. One set for the afternoon is not late at its own time, and
  // Bumbo was down at the brief's time only if it started after it.
  function lateMark(day: Day, time: string): string | undefined {
    const { zone, briefTime } = home.settings;
    if (briefTime >= NOON || time <= NOON) return undefined;
    const start = startedAt();
    const down = `${dayIn(zone, start)} ${timeIn(zone, start)}` > `${day} ${briefTime}`;
    return down ? `(late: Bumbo was down at ${briefTime})` : "(late)";
  }

  async function brief(day: Day, time: string, retry: boolean): Promise<string> {
    await board.postBrief(day, lateMark(day, time), retry);
    return `Posted the brief for ${weekdayDay(day)}.`;
  }

  async function ask(subject: CardSubject): Promise<void> {
    await fire("three-day", subjectText(subject), async (retry) => {
      const { number } = subject;
      const item = await board.postCard(subject, retry);
      return item ? `Asked about ${number}. ${item.text}.` : `No card for item ${number}.`;
    });
  }

  async function askAbout(day: Day): Promise<void> {
    for (const { number } of threeDayItems(todo.read())) await ask({ number, day });
  }

  async function adopt(day: Day): Promise<void> {
    await fire("brief", day, async () =>
      (await board.adoptBrief(day))
        ? `Found the brief for ${weekdayDay(day)}.`
        : `No brief for ${weekdayDay(day)}: its day is over.`,
    );
  }

  // A firing begun and not finished may have sent its message. Without its row a card would keep its
  // buttons and a brief would lack its thread, even once neither is due any more.
  async function finishBegun(today: Day): Promise<void> {
    const begun = db
      .prepare(
        "SELECT trigger, period FROM firings " +
          "WHERE trigger IN ('brief', 'three-day') AND state = 'started' ORDER BY period",
      )
      .all();
    for (const { trigger, period } of begun) {
      if (trigger === "three-day") await ask(parseSubject(String(period)));
      // The brief of the to-do's own day is still due, and is fired as that.
      else if (String(period) < currentDay(today)) await adopt(String(period));
    }
  }

  // The to-do's day. One that cannot be read leaves the zone's date, so that its refusal is told.
  function currentDay(day: Day): Day {
    try {
      return todo.read().day;
    } catch (error) {
      if (error instanceof Refusal) return day;
      throw error;
    }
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

    // Before the day end, which voids the cards that are there.
    await attempt("Finishing what was begun", () => finishBegun(day));
    await fire("day-end", day, () => dayEnd(day));
    // After a switch to a zone that is a day behind, the day stays where it was until the zone
    // catches up: there is no brief to post for a day already gone.
    if (time >= briefTime && day === currentDay(day)) {
      const briefed = await fire("brief", day, (retry) => brief(day, time, retry));
      // The cards come after the day's brief.
      if (briefed) await attempt("Asking about old items", () => askAbout(day));
    }
    await attempt("Bringing the door up to date", () => board.mend());
    await attempt("Catching up on messages", catchUp);
    await attempt("Sending a held ping", () => pings.flush());
    if (pruned !== day) {
      await attempt("Pruning old sessions", async () => {
        await pruneSessions(sessions, now);
        pruned = day;
      });
    }
  };
}
