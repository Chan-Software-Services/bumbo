import { afterEach, describe, expect, it } from "vitest";
import { fakeDoor } from "../../src/door/fake.ts";
import { pinger } from "../../src/engine/ping.ts";
import { openHome } from "../../src/home/home.ts";
import { openStore, type Store } from "../../src/store/store.ts";
import { start, texts } from "../support/bumbo.ts";
import { fakeClock } from "../support/clock.ts";
import { DANIEL, home } from "../support/daniel.ts";

// Every time is Taipei's, the home's zone, whose quiet hours are 22:00 to 08:00.
const at = (day: number, time: string) => `2026-12-${day}T${time}+08:00`;

const MENTIONED = `<@${DANIEL}> Update failed.`;

const stores = new Set<Store>();

const release = (store: Store) => {
  if (stores.delete(store)) store.close();
};

afterEach(() => {
  for (const store of stores) release(store);
});

function setUp(time: string, dir = home()) {
  const store = openStore(dir);
  stores.add(store);
  const door = fakeDoor();
  const clock = fakeClock(time);
  const pings = pinger({ store, home: openHome(dir), door, clock });
  return { dir, store, door, clock, pings };
}

describe("a ping", () => {
  it("mentions Daniel in #needs-you", async () => {
    const { door, pings } = setUp(at(18, "12:00"));

    await pings.ping("Update failed.");

    expect(door.posts("needsYou")).toEqual([
      { text: MENTIONED, allowedMentions: { users: [DANIEL] } },
    ]);
  });

  it.each(["22:00", "23:30", "00:00", "07:59"])(
    "made at %s is held to the end of quiet hours",
    async (time) => {
      const day = time < "08:00" ? 19 : 18;
      const { door, clock, pings } = setUp(at(day, time));

      await pings.ping("Update failed.");
      await clock.advanceTo(at(19, "07:59"));
      await pings.flush();
      expect(door.posts("needsYou")).toEqual([]);

      await clock.advanceTo(at(19, "08:00"));
      await pings.flush();
      await pings.flush();

      expect(texts(door.posts("needsYou"))).toEqual([MENTIONED]);
    },
  );

  it("posts without the mention past the day's cap, which the next day starts again", async () => {
    const { door, clock, pings } = setUp(at(18, "12:00"));

    for (const name of ["one", "two", "three", "four"]) await pings.ping(name);
    await clock.advanceTo(at(19, "12:00"));
    await pings.ping("five");

    expect(door.posts("needsYou")).toEqual([
      { text: `<@${DANIEL}> one`, allowedMentions: { users: [DANIEL] } },
      { text: `<@${DANIEL}> two`, allowedMentions: { users: [DANIEL] } },
      { text: `<@${DANIEL}> three`, allowedMentions: { users: [DANIEL] } },
      { text: "four" },
      { text: `<@${DANIEL}> five`, allowedMentions: { users: [DANIEL] } },
    ]);
  });

  it("is kept when its post fails, and sent once later", async () => {
    const { door, pings } = setUp(at(18, "12:00"));
    door.failNext(1);

    await expect(pings.ping("Update failed.")).rejects.toThrow("told to fail");
    await pings.flush();
    await pings.flush();

    expect(texts(door.posts("needsYou"))).toEqual([MENTIONED]);
  });

  it("held when Bumbo stops is sent by a sweep of the next one", async () => {
    const first = setUp(at(18, "23:00"));
    await first.pings.ping("Update failed.");
    release(first.store);
    const clock = fakeClock(at(19, "07:59"));

    const { door } = await start(first.dir, clock);
    expect(door.posts("needsYou")).toEqual([]);
    await clock.advanceTo(at(19, "08:00"));

    expect(texts(door.posts("needsYou"))).toEqual([MENTIONED]);
  });
});

describe("a card that pings", () => {
  const RETRY = {
    kind: "button",
    customId: "made-up",
    label: "Try again",
    style: "primary",
  } as const;
  const CARD = { text: "Update failed.", components: [RETRY] };

  it("is posted with its buttons and the mention, and says which message it is", async () => {
    const { door, pings } = setUp(at(18, "12:00"));

    const ref = await pings.card(CARD, "Look at the card.");

    expect(ref).toEqual({ channelId: "needsYou", messageId: "m1" });
    expect(door.posts("needsYou")).toEqual([
      { text: MENTIONED, components: [RETRY], allowedMentions: { users: [DANIEL] } },
    ]);
  });

  it("in quiet hours is posted at once with no mention, and pings once they end", async () => {
    const { door, clock, pings } = setUp(at(18, "23:30"));

    await pings.card(CARD, "Look at the card.");

    expect(door.posts("needsYou")).toEqual([CARD]);

    clock.set(at(19, "08:00"));
    await pings.flush();

    expect(door.posts("needsYou").slice(1)).toEqual([
      { text: `<@${DANIEL}> Look at the card.`, allowedMentions: { users: [DANIEL] } },
    ]);
  });

  it("counts toward the day's cap, past which it is posted without the mention", async () => {
    const { door, pings } = setUp(at(18, "12:00"));
    for (let sent = 0; sent < 3; sent++) await pings.ping("Update failed.");

    await pings.card(CARD, "Look at the card.");
    await pings.flush();

    expect(door.posts("needsYou").slice(3)).toEqual([CARD]);
  });

  it("holds no ping when its post fails", async () => {
    const { door, clock, pings } = setUp(at(18, "23:30"));
    door.failNext(1);

    await expect(pings.card(CARD, "Look at the card.")).rejects.toThrow();
    clock.set(at(19, "08:00"));
    await pings.flush();

    expect(door.posts("needsYou")).toEqual([]);
  });
});
