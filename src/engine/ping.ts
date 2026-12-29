// The one ping: the only mention of Daniel, never in quiet hours and only so often in a day.
import type { Door, Message, MessageRef } from "../door/port.ts";
import type { Home } from "../home/home.ts";
import type { Store } from "../store/store.ts";
import { dayIn, timeIn } from "../todo/dates.ts";
import type { Clock } from "./clock.ts";
import { queue } from "./queue.ts";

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
  // One sending at a time, or two would both post the ping that has waited longest.
  const oneAtATime = queue();

  const held = (): string[] => JSON.parse(meta.get("held_pings") ?? "[]");

  // How many mentions this day has had.
  function mentions(day: string): number {
    const last = JSON.parse(meta.get("pings") ?? "{}") as { day?: string; count?: number };
    return last.day === day ? (last.count ?? 0) : 0;
  }

  const quiet = (now: Date): boolean =>
    within(timeIn(home.settings.zone, now), home.settings.quietHours);

  /** Posts `message` in `#needs-you`, mentioning Daniel when that is wanted and the day has one left. */
  async function post(message: Message, now: Date, mentioning: boolean): Promise<MessageRef> {
    const { zone, pingsPerDay, danielUserId } = home.settings;
    const day = dayIn(zone, now);
    const count = mentions(day);
    const mention = mentioning && count < pingsPerDay ? danielUserId : undefined;
    const ref = await door.post(
      "needsYou",
      mention
        ? {
            ...message,
            text: `${door.traits.mention(mention)} ${message.text}`,
            allowedMentions: { users: [mention] },
          }
        : message,
    );
    if (mention) meta.set("pings", JSON.stringify({ day, count: count + 1 }));
    return ref;
  }

  async function send(): Promise<void> {
    for (let [text] = held(); text !== undefined; [text] = held()) {
      const now = clock.now();
      if (quiet(now)) return;
      await post({ text }, now, true);
      meta.set("held_pings", JSON.stringify(held().slice(1)));
    }
  }

  const hold = (text: string): void => meta.set("held_pings", JSON.stringify([...held(), text]));

  const flush = (): Promise<void> => oneAtATime(send);

  return {
    /**
     * Posts `text` in `#needs-you`, with a mention of Daniel until the day's cap is reached, or
     * holds it to the end of quiet hours.
     */
    ping: (text: string): Promise<void> => {
      hold(text);
      return flush();
    },
    /**
     * Posts `message` in `#needs-you` at once, whatever the hour, as a ping when it is not a quiet
     * one. In quiet hours it carries no mention, and `later` is held as the ping for their end.
     */
    card: (message: Message, later: string): Promise<MessageRef> =>
      oneAtATime(async () => {
        const now = clock.now();
        const ref = await post(message, now, !quiet(now));
        if (quiet(now)) hold(later);
        return ref;
      }),
    /** Sends what is held, when it may be. */
    flush,
    /** Whether it is a quiet hour now, in which a ping is held. */
    isQuiet: () => quiet(clock.now()),
  };
}
