// What every door adapter does: each adapter's own test file calls this with a way to make it.
// It posts in `#activity` alone, made-up text that starts `[test] `, since one of its doors is the
// real Discord (docs/adr/0008).
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { COMMANDS } from "../../src/door/commands.ts";
import {
  type Button,
  type CommandSpec,
  type Component,
  type Door,
  type DoorEvent,
  MessageGone,
  type MessageRef,
  type SelectMenu,
} from "../../src/door/port.ts";

/** A message as the door's server holds it. */
export interface Seen {
  text: string;
  suppressEmbeds: boolean;
  /** The ids of the users it pings. */
  mentions: string[];
  components: Component[];
}

/** A press for the door to raise as if its server sent it. */
export interface Press {
  kind: "button";
  userId: string;
  customId: string;
}

export interface Subject {
  /** Not yet connected: the contract connects it and closes it. */
  door: Door & {
    raise(event: Press): Promise<{ uses: { name: string; args: unknown[] }[] }>;
  };
  /** The id of a user the server knows, which a text can name without anyone being disturbed. */
  someone: string;
  seen(ref: MessageRef): Promise<Seen>;
  /** Deletes a message of Bumbo's, as someone in the server would. */
  remove(ref: MessageRef): Promise<void> | void;
  /** The commands as the server holds them. */
  commands(): Promise<CommandSpec[]>;
  /** Runs after the door is closed. */
  close?(): Promise<void>;
}

const QUIET = { suppressEmbeds: true, allowedMentions: { users: [] } };

const select: SelectMenu = {
  kind: "select",
  customId: "test-done",
  placeholder: "Mark done…",
  options: [
    { value: "1", label: "1. Buy twine" },
    { value: "2", label: "2. Oil the gate" },
  ],
};
const several: SelectMenu = {
  ...select,
  customId: "test-drop",
  placeholder: "Drop…",
  multiple: true,
};
const buttons: Button[] = (["primary", "secondary", "success", "danger"] as const).map((style) => ({
  kind: "button",
  customId: `test-${style}`,
  label: `A ${style} one`,
  style,
}));

export function doorContract(name: string, make: () => Subject | Promise<Subject>): void {
  describe(`the door contract: ${name}`, () => {
    let made: Subject | undefined;
    let connected = false;
    let handle: (event: DoorEvent) => Promise<void> = async () => {};

    const subject = (): Subject => {
      if (!made) throw new Error("The door was not made");
      return made;
    };
    const post = (text: string, components?: Component[]) =>
      subject().door.post("activity", { text, ...QUIET, ...(components ? { components } : {}) });

    beforeAll(async () => {
      made = await make();
      await made.door.connect((event) => handle(event));
      connected = true;
    });

    // This runs after a setup that failed too, and then there is no door to close or clean.
    afterAll(async () => {
      if (connected) await made?.door.close();
      await made?.close?.();
    });

    it("posts with embeds suppressed and nobody pinged", async () => {
      const text = `[test] A made-up post for ${subject().door.traits.mention(subject().someone)}: https://example.com/twine`;

      const ref = await post(text);

      expect(await subject().seen(ref)).toEqual({
        text,
        suppressEmbeds: true,
        mentions: [],
        components: [],
      });
    });

    it("shows a post's selects and buttons", async () => {
      const components = [select, several, ...buttons];

      const ref = await post("[test] A made-up card.", components);

      expect((await subject().seen(ref)).components).toEqual(components);
    });

    it("edits a post in place, taking its buttons away", async () => {
      const ref = await post("[test] A made-up card to answer.", buttons);

      await subject().door.edit(ref, { text: "[test] Answered.", ...QUIET });

      expect(await subject().seen(ref)).toEqual({
        text: "[test] Answered.",
        suppressEmbeds: true,
        mentions: [],
        components: [],
      });
    });

    it("says that a deleted message is gone, when asked and to an edit", async () => {
      const ref = await post("[test] A made-up card to delete.", buttons);
      expect(await subject().door.has(ref)).toBe(true);

      await subject().remove(ref);

      expect(await subject().door.has(ref)).toBe(false);
      await expect(subject().door.edit(ref, { text: "[test] Late.", ...QUIET })).rejects.toThrow(
        MessageGone,
      );
    });

    it("starts a thread on a post, and types and replies there", async () => {
      const { door, seen } = subject();
      const ref = await post("[test] A made-up day.");

      const threadId = await door.startThread(ref, "[test] A made-up thread");
      await door.typing(threadId);
      const reply = await door.reply(threadId, { text: "[test] A made-up reply.", ...QUIET });

      expect(reply.channelId).toBe(threadId);
      expect((await seen(reply)).text).toBe("[test] A made-up reply.");
      expect(await door.startThread(ref, "[test] A second try")).toBe(threadId);
    });

    it("lists what was written in a thread since a time, and nothing from before it", async () => {
      const { door } = subject();
      const ref = await post("[test] A made-up day.");
      const threadId = await door.startThread(ref, "[test] A made-up thread");
      const first = await door.reply(threadId, { text: "[test] The first reply.", ...QUIET });
      const second = await door.reply(threadId, { text: "[test] The second reply.", ...QUIET });
      await door.edit(second, { text: "[test] The second reply, edited.", ...QUIET });
      const inThread = async (since: Date) =>
        (await door.writtenSince(since)).filter((each) => each.ref.channelId === threadId);

      const all = await inThread(new Date(0));
      expect(all).toMatchObject([
        { ref: first, text: "[test] The first reply.", edited: false },
        { ref: second, text: "[test] The second reply, edited.", edited: true },
      ]);
      for (const each of all)
        expect(each).toMatchObject({ topLevel: false, own: true, ours: true });
      const after = new Date((all[1]?.at.getTime() ?? 0) + 1);
      expect(await inThread(after)).toEqual([]);
    });

    it("finds its recent posts, the newest first, each with its thread", async () => {
      const { door } = subject();
      const older = await post("[test] The older of two.");
      const threadId = await door.startThread(older, "[test] The older one's thread");
      const newer = await post("[test] The newer of two.");

      expect(await door.recentOwnPosts("activity", 2)).toEqual([
        { ref: newer, text: "[test] The newer of two." },
        { ref: older, text: "[test] The older of two.", threadId },
      ]);
      expect(await door.recentOwnPosts("activity", 1)).toHaveLength(1);
    });

    it("takes a message as long as it says it does, and no longer one", async () => {
      const { messageLength } = subject().door.traits;
      const longest = "[test] A made-up long post. ".padEnd(messageLength, "x");

      const ref = await post(longest);

      expect((await subject().seen(ref)).text).toBe(longest);
      await expect(post(`${longest}x`)).rejects.toThrow();
      await expect(subject().door.edit(ref, { text: `${longest}x`, ...QUIET })).rejects.toThrow();
    });

    it("takes a select as full as it says it does, and no fuller one", async () => {
      const { selectOptions, optionLength } = subject().door.traits;
      const full = (count: number, length: number): SelectMenu => ({
        ...select,
        options: Array.from({ length: count }, (_, i) => ({
          value: `${i}`,
          label: `${i}. A made-up item `.padEnd(length, "x"),
        })),
      });
      const fullest = full(selectOptions, optionLength);

      const ref = await post("[test] A made-up full card.", [fullest]);

      expect((await subject().seen(ref)).components).toEqual([fullest]);
      const oneOver = [
        full(selectOptions + 1, optionLength),
        full(selectOptions, optionLength + 1),
      ];
      for (const over of oneOver) {
        await expect(post("[test] A made-up card too full.", [over])).rejects.toThrow();
      }
    });

    it("mentions a user with the words it says it does", async () => {
      const { door, someone, seen } = subject();

      const ref = await door.post("activity", {
        text: `[test] A made-up post for ${door.traits.mention(someone)}`,
        suppressEmbeds: true,
        allowedMentions: { users: [someone] },
      });

      expect((await seen(ref)).mentions).toEqual([someone]);
    });

    it("takes the mention before a text off it, whoever's it is, and leaves any other text", () => {
      const { door, someone } = subject();
      const { mention, unmentioned } = door.traits;

      for (const user of [someone, "100000000000000009"]) {
        expect(unmentioned(`${mention(user)} A made-up post.`)).toBe("A made-up post.");
      }
      for (const text of ["A made-up post.", `A made-up post for ${mention(someone)} too`, ""]) {
        expect(unmentioned(text)).toBe(text);
      }
    });

    it("says how long it shows the typing indicator", () => {
      // Bumbo shows it again 2 seconds before it ends.
      expect(subject().door.traits.typingLasts).toBeGreaterThan(2000);
    });

    it("says what it links without a scheme, as the source of a pattern", () => {
      const bare = new RegExp(`^(?:${subject().door.traits.bareLinks})`, "iu");

      expect("www.example.com").toMatch(bare);
      expect("twine").not.toMatch(bare);
    });

    it("registers the commands", async () => {
      await subject().door.registerCommands(COMMANDS);

      expect(await subject().commands()).toEqual(COMMANDS);
    });

    it("hands a raised press to its listener, with a respond that records its use", async () => {
      const got: DoorEvent[] = [];
      handle = async (event) => {
        got.push(event);
        if (event.kind === "button")
          await event.respond.ack("[test] Pressed.", { ephemeral: true });
      };

      const { uses } = await subject().door.raise({
        kind: "button",
        userId: "100000000000000001",
        customId: "test-press",
      });

      expect(got).toMatchObject([
        { kind: "button", userId: "100000000000000001", customId: "test-press" },
      ]);
      expect(uses).toMatchObject([{ name: "ack", args: ["[test] Pressed.", { ephemeral: true }] }]);
    });
  });
}
