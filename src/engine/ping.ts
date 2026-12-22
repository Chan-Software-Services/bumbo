// The one ping: the only mention of Daniel, never in quiet hours and only so often in a day.
import type { Door } from "../door/port.ts";
import type { Home } from "../home/home.ts";
import type { Store } from "../store/store.ts";
import { dayIn, timeIn } from "../todo/dates.ts";
import type { Clock } from "./clock.ts";

export interface PingerDeps {
  store: Store;
  home: Home;
  door: Door;
  clock: Clock;
}

export type Pinger = ReturnType<typeof pinger>;

/** Whether `time` is between `from` and `to`, which may be on either side of midnight. */
const within = (time: string, [from, to]: [string, string]): boolean =>
  from <= to ? time >= from && time < to : time >= from || time < to;

export function pinger({ store, home, door, clock }: PingerDeps) {
  const { meta } = store;
  // One sending at a time, or two would both post the ping at the head of the queue.
  let turn: Promise<unknown> = Promise.resolve();

  const held = (): string[] => JSON.parse(meta.get("held_pings") ?? "[]");

  // How many mentions this day has had.
  function mentions(day: string): number {
    const last = JSON.parse(meta.get("pings") ?? "{}") as { day?: string; count?: number };
    return last.day === day ? (last.count ?? 0) : 0;
  }

  async function send(): Promise<void> {
    const { zone, quietHours, pingsPerDay, danielUserId } = home.settings;
    for (let [text] = held(); text !== undefined; [text] = held()) {
      const now = clock.now();
      if (within(timeIn(zone, now), quietHours)) return;
      const day = dayIn(zone, now);
      const count = mentions(day);
      const mention = count < pingsPerDay ? danielUserId : undefined;
      await door.post(
        "needsYou",
        mention
          ? { text: `<@${mention}> ${text}`, allowedMentions: { users: [mention] } }
          : { text },
      );
      if (mention) meta.set("pings", JSON.stringify({ day, count: count + 1 }));
      meta.set("held_pings", JSON.stringify(held().slice(1)));
    }
  }

  function flush(): Promise<void> {
    const next = turn.then(send);
    turn = next.catch(() => {});
    return next;
  }

  return {
    /** Posts `text` in `#needs-you` with a mention of Daniel, or holds it until it may be. */
    ping: (text: string): Promise<void> => {
      meta.set("held_pings", JSON.stringify([...held(), text]));
      return flush();
    },
    /** Sends what is held, when it may be. */
    flush,
  };
}
