import { describe, expect, it, vi } from "vitest";
import { type FakeDoor, fakeDoor } from "../../src/door/fake.ts";
import { openHome } from "../../src/home/home.ts";
import { openTodo } from "../../src/todo/todo.ts";
import { addAt, start, texts } from "../support/bumbo.ts";
import { fakeClock } from "../support/clock.ts";
import { home, press, receipt, said } from "../support/daniel.ts";

// Every time is Taipei's, the home's zone.
const at = (day: number, time: string) => `2026-12-${day}T${time}+08:00`;

const QUESTION = "**1. Oil the gate** has been open 3 days, since Wed 16 Dec.";

type Channel = Parameters<FakeDoor["post"]>[0];

/** A door whose post to `channel` goes out and is never heard of again, as at a crash. */
function crashingOn(channel: Channel) {
  const door = fakeDoor();
  const { post } = door;
  door.post = async (to, message) => {
    const ref = await post(to, message);
    if (to === channel) throw new Error("Killed after the post");
    return ref;
  };
  const mend = () => {
    door.post = post;
  };
  return { door, mend };
}

/** A home whose "1. Oil the gate" is on its third day on the 18th. */
function thirdDay() {
  const dir = home();
  addAt(dir, at(16, "12:00"), ["Oil the gate"]);
  return dir;
}

/** A change to the to-do that Discord has not seen. */
function behindItsBack(
  dir: string,
  time: string,
  change: (todo: ReturnType<typeof openTodo>) => void,
) {
  change(openTodo(openHome(dir), () => new Date(time)));
}

/** A Bumbo that was killed just after its post to `channel`, at 08:00 on the 18th. */
async function killedAfter(channel: Channel, dir: string): Promise<FakeDoor> {
  vi.spyOn(console, "error").mockImplementation(() => {});
  const { door, mend } = crashingOn(channel);
  const { bumbo } = await start(dir, fakeClock(at(18, "08:00")), { door });
  await bumbo.close();
  mend();
  return door;
}

describe("a brief cut off between its thread and its row", () => {
  it("is one brief with that one thread after the next sweep", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const door = fakeDoor();
    const { startThread } = door;
    door.startThread = async (ref, name) => {
      door.startThread = startThread;
      await startThread(ref, name);
      throw new Error("Cut off after the thread");
    };
    const clock = fakeClock(at(18, "08:00"));
    await start(home(), clock, { door });

    await clock.advance(60_000);

    expect(door.posts("brief")).toHaveLength(1);
    expect(door.calls.filter(({ name }) => name === "startThread")).toHaveLength(1);
    expect(await door.recentOwnPosts("brief", 2)).toEqual([
      expect.objectContaining({ threadId: expect.any(String) }),
    ]);
    expect(texts(door.posts("activity"))).toContain("Posted the brief for Fri 2026-12-18.");
    error.mockRestore();
  });
});

describe("a start after a crash", () => {
  it("adopts the brief it had posted, and posts no second one", async () => {
    const dir = thirdDay();
    const door = await killedAfter("brief", dir);

    behindItsBack(dir, at(18, "08:05"), (todo) => todo.add(["Milk"]));
    await start(dir, fakeClock(at(18, "08:10")), { door });

    expect(door.posts("brief")).toHaveLength(1);
    expect(texts(door.posts("brief"))[0]).toContain("2. Milk");
  });

  it("adopts the card it had posted, and takes a press on it", async () => {
    const dir = thirdDay();
    const door = await killedAfter("needsYou", dir);

    await start(dir, fakeClock(at(18, "08:10")), { door });

    expect(texts(door.posts("needsYou"))).toEqual([QUESTION]);
    expect(said(await press(door, "card:keep:1:2026-12-18"))).toEqual(
      receipt("Kept: 1. Oil the gate"),
    );
  });

  it("rewrites a card it had posted whose item was closed meanwhile", async () => {
    const dir = thirdDay();
    const door = await killedAfter("needsYou", dir);

    behindItsBack(dir, at(18, "08:05"), (todo) => todo.done([1]));
    await start(dir, fakeClock(at(18, "08:10")), { door });

    expect(door.posts("needsYou")).toMatchObject([{ text: "Done on Fri 18 Dec.", components: [] }]);
  });

  it("rewrites a card it had posted whose item was closed before a later day's start", async () => {
    const dir = thirdDay();
    const door = await killedAfter("needsYou", dir);

    behindItsBack(dir, at(18, "08:05"), (todo) => todo.done([1]));
    await start(dir, fakeClock(at(19, "07:00")), { door });

    expect(door.posts("needsYou")).toMatchObject([{ text: "Done on Fri 18 Dec.", components: [] }]);
  });

  it("keeps the answer a card had on its day, though it starts on a later one", async () => {
    const dir = thirdDay();
    const door = fakeDoor();
    const { bumbo } = await start(dir, fakeClock(at(18, "08:00")), { door });
    await bumbo.close();

    behindItsBack(dir, at(18, "08:05"), (todo) => todo.done([1]));
    await start(dir, fakeClock(at(19, "07:00")), { door });

    expect(door.posts("needsYou")).toMatchObject([{ text: "Done on Fri 18 Dec.", components: [] }]);
  });

  it("adopts an earlier day's brief it had posted, and opens its thread", async () => {
    const dir = thirdDay();
    const door = await killedAfter("brief", dir);

    const clock = fakeClock(at(19, "07:00"));
    await start(dir, clock, { door });

    expect(await door.recentOwnPosts("brief", 5)).toMatchObject([
      { text: expect.stringContaining("18 Dec"), threadId: expect.any(String) },
    ]);
    await clock.advanceTo(at(19, "08:00"));
    expect(door.posts("brief")).toHaveLength(2);
  });

  it("posts no brief for an earlier day whose brief never went out", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const dir = thirdDay();
    const door = fakeDoor();
    const { post } = door;
    door.post = async () => {
      throw new Error("Discord is down");
    };
    const { bumbo } = await start(dir, fakeClock(at(18, "08:00")), { door });
    await bumbo.close();
    door.post = post;

    await start(dir, fakeClock(at(19, "07:00")), { door });

    expect(door.posts("brief")).toEqual([]);
  });

  it("voids a card it had posted on an earlier day", async () => {
    const dir = thirdDay();
    const door = await killedAfter("needsYou", dir);

    await start(dir, fakeClock(at(19, "07:00")), { door });

    expect(door.posts("needsYou")).toMatchObject([
      { text: "No answer; asked again tomorrow.", components: [] },
    ]);
  });

  it("voids an earlier day's card that it could not look for at once", async () => {
    const dir = thirdDay();
    const door = await killedAfter("needsYou", dir);
    const { recentOwnPosts } = door;
    door.recentOwnPosts = async () => {
      door.recentOwnPosts = recentOwnPosts;
      throw new Error("Discord is down");
    };
    const clock = fakeClock(at(19, "07:00"));

    await start(dir, clock, { door });
    await clock.advanceTo(at(19, "07:01"));

    expect(door.posts("needsYou")).toMatchObject([
      { text: "No answer; asked again tomorrow.", components: [] },
    ]);
  });
});

describe("a start", () => {
  it("edits every open card and the brief to the to-do as it is now", async () => {
    const dir = thirdDay();
    const door = fakeDoor();
    const { bumbo } = await start(dir, fakeClock(at(18, "08:00")), { door });
    await bumbo.close();

    behindItsBack(dir, at(18, "08:05"), (todo) => {
      todo.done([1]);
      todo.add(["Milk"]);
    });
    await start(dir, fakeClock(at(18, "08:10")), { door });

    expect(door.posts("needsYou")).toMatchObject([{ text: "Done on Fri 18 Dec.", components: [] }]);
    expect(texts(door.posts("brief"))[0]).toContain("2. Milk");
    expect(texts(door.posts("brief"))[0]).not.toContain("Needs you");
  });
});

describe("a brief that does not go out", () => {
  it("is posted once by the sweep after two failures", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const clock = fakeClock(at(18, "07:59"));
    const { door } = await start(home(), clock);

    door.failNext(2);
    await clock.advanceTo(at(18, "08:03"));

    expect(door.posts("brief")).toHaveLength(1);
    expect(door.calls.filter(({ failed }) => failed)).toHaveLength(2);
  });
});
