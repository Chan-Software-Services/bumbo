import { describe, expect, it } from "vitest";
import { fakeDoor } from "../../src/door/fake.ts";
import type { DoorEvent, Modal } from "../../src/door/port.ts";

const ephemeral = { ephemeral: true };

const form: Modal = {
  customId: "add",
  title: "Add",
  fields: [{ id: "text", label: "What", style: "short", required: true, maxLength: 200 }],
};

/** A connected fake door whose events go to `handle`. */
async function connected(handle: (event: DoorEvent) => Promise<void> = async () => {}) {
  const door = fakeDoor();
  await door.connect(handle);
  return door;
}

const press = { kind: "button" as const, userId: "1", customId: "add" };
const pick = { kind: "select" as const, userId: "1", customId: "done", values: ["1"] };

describe("the fake door's respond", () => {
  it("records its one use", async () => {
    const door = await connected(async (event) => {
      if (event.kind === "button") await event.respond.ack("Added.", ephemeral);
    });

    const { uses } = await door.raise(press);

    expect(uses).toEqual([{ name: "ack", args: ["Added.", ephemeral], failed: false }]);
    expect(door.calls).toContainEqual(uses[0]);
    door.check();
  });

  it("takes a follow-up after a defer, and a form on a button", async () => {
    const door = await connected(async (event) => {
      if (event.kind !== "button") return;
      if (event.customId === "add") return event.respond.openModal(form);
      await event.respond.defer(ephemeral);
      await event.respond.followUp("Done.");
    });

    expect((await door.raise(press)).uses.map((use) => use.name)).toEqual(["openModal"]);
    const later = await door.raise({ ...press, customId: "later" });
    expect(later.uses.map((use) => use.name)).toEqual(["defer", "followUp"]);
    door.check();
  });

  it("fails the test when it is used twice", async () => {
    const door = await connected(async (event) => {
      if (event.kind !== "button") return;
      await event.respond.ack("One.", ephemeral);
      await event.respond.ack("Two.", ephemeral).catch(() => {});
    });

    await expect(door.raise(press)).rejects.toThrow("button add: respond was used twice");
    expect(() => door.check()).toThrow("used twice");
  });

  it("fails the test when it is not used", async () => {
    const door = await connected();

    await expect(door.raise(pick)).rejects.toThrow("select done: respond was not used");
    expect(() => door.check()).toThrow("not used");
  });

  it("fails the test when a defer is never followed up, or a follow-up has no defer", async () => {
    const door = await connected(async (event) => {
      if (event.kind !== "button") return;
      if (event.customId === "add") return event.respond.defer(ephemeral);
      await event.respond.followUp("Done.");
    });

    await door.raise(press);
    expect(() => door.check()).toThrow("button add: defer was never followed up");

    await expect(door.raise({ ...press, customId: "none" })).rejects.toThrow(
      "button none: followUp without a defer",
    );
  });

  it("fails the test when it is not used by a handler that threw", async () => {
    const door = await connected(async () => {
      throw new Error("handler broke");
    });

    await expect(door.raise(press)).rejects.toThrow("handler broke");

    expect(() => door.check()).toThrow("button add: respond was not used");
  });

  it("counts a follow-up that failed as none, and takes it again", async () => {
    const door = await connected(async (event) => {
      if (event.kind !== "button") return;
      await event.respond.defer(ephemeral);
      door.failNext(1);
      await event.respond.followUp("Done.").catch(() => {});
      if (event.customId === "retry") await event.respond.followUp("Done.");
    });

    await door.raise({ ...press, customId: "retry" });
    door.check();
    await door.raise(press);

    expect(() => door.check()).toThrow("button add: defer was never followed up");
  });

  it("refuses a form on a select", async () => {
    const refusals: unknown[] = [];
    const door = await connected(async (event) => {
      if (event.kind !== "select") return;
      // The type has no `openModal`; a door refuses it all the same.
      const respond = event.respond as unknown as { openModal(modal: Modal): Promise<void> };
      await respond.openModal(form).catch((error) => refusals.push(error.message));
      await event.respond.ack("No form here.", ephemeral);
    });

    await door.raise(pick);

    expect(refusals).toEqual(["select done: a select cannot open a form"]);
    door.check();
  });
});

describe("the fake door told to fail its next two calls", () => {
  it("fails them and then succeeds", async () => {
    const door = await connected();
    door.failNext(2);

    await expect(door.post("brief", { text: "one" })).rejects.toThrow("told to fail");
    await expect(door.post("brief", { text: "two" })).rejects.toThrow("told to fail");
    await door.post("brief", { text: "three" });

    expect(door.posts("brief").map((post) => post.text)).toEqual(["three"]);
    expect(door.calls.map((call) => call.failed)).toEqual([false, true, true, false]);
  });
});

describe("the fake door's calls", () => {
  it("include closing it", async () => {
    const door = await connected();

    await door.close();

    expect(door.calls.map((call) => call.name)).toEqual(["connect", "close"]);
  });
});

describe("the fake door's messages", () => {
  it("are edited in place, keep their thread and are Bumbo's own recent posts", async () => {
    const door = await connected();
    const first = await door.post("brief", { text: "one" });
    const second = await door.post("brief", { text: "two" });
    const thread = await door.startThread(first, "Today");
    await door.reply(thread, { text: "in the thread" });

    await door.edit(first, { text: "one, edited" });

    expect(door.posts("brief").map((post) => post.text)).toEqual(["one, edited", "two"]);
    expect(door.replies(thread).map((reply) => reply.text)).toEqual(["in the thread"]);
    expect(await door.recentOwnPosts("brief", 5)).toEqual([
      { ref: second, text: "two" },
      { ref: first, text: "one, edited", threadId: thread },
    ]);
    expect(await door.recentOwnPosts("brief", 1)).toHaveLength(1);
  });

  it("include Daniel's, which a thread can be opened on", async () => {
    const events: DoorEvent[] = [];
    const door = await connected(async (event) => {
      events.push(event);
    });

    const { ref } = await door.raise({ kind: "message", userId: "1", text: "hello" });
    const thread = await door.startThread(ref as NonNullable<typeof ref>, "hello");
    await door.raise({ kind: "message", userId: "1", text: "again", threadId: thread });

    expect(events).toMatchObject([
      { text: "hello", topLevel: true, ref: { channelId: "chat" } },
      { text: "again", topLevel: false, ref: { channelId: thread } },
    ]);
    // Daniel's message is not Bumbo's to edit.
    await expect(door.edit(ref as NonNullable<typeof ref>, { text: "no" })).rejects.toThrow();
  });

  it("refuses a thread that does not exist", async () => {
    const door = await connected();

    await expect(door.reply("t9", { text: "no" })).rejects.toThrow("no thread t9");
    await expect(door.typing("t9")).rejects.toThrow("no thread t9");
  });
});
