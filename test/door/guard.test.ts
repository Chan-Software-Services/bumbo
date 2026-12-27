import { describe, expect, it } from "vitest";
import { TRAITS } from "../../src/door/discord/traits.ts";
import { fakeDoor } from "../../src/door/fake.ts";
import type { DoorTraits, ModalRespond } from "../../src/door/port.ts";
import { guardDoor } from "../../src/door/wrap.ts";

const DANIEL = "100000000000000001";

/** A guarded door in front of the fake one, which shows what reached it. */
function guarded(traits?: Partial<DoorTraits>) {
  const fake = fakeDoor(traits);
  return { fake, door: guardDoor(fake, { danielUserId: DANIEL }) };
}

/** The text that reaches the door when `text` is posted. */
async function posted(text: string): Promise<string | undefined> {
  const { fake, door } = guarded();
  await door.post("brief", { text });
  return fake.posts("brief")[0]?.text;
}

describe("a card number", () => {
  it.each([
    ["with spaces", "4111 1111 1111 1111", "•••• 1111"],
    ["with dashes", "5555-5555-5555-4444", "•••• 4444"],
    ["with neither", "378282246310005", "•••• 0005"],
  ])("written %s is masked to its last four digits", async (_how, card, masked) => {
    expect(await posted(`Pay with ${card} today`)).toBe(`Pay with ${masked} today`);
  });

  it.each([
    ["13 digits", "4222222222222", "•••• 2222"],
    ["19 digits", "4111111111111111110", "•••• 1110"],
  ])("of %s is masked", async (_length, card, masked) => {
    expect(await posted(card)).toBe(masked);
  });

  it.each([
    ["its security code", "4111 1111 1111 1111 123", "•••• 1111 123"],
    ["its expiry", "4111 1111 1111 1111 12/27", "•••• 1111 12/27"],
    ["a count before it", "2 4111-1111-1111-1111", "2 •••• 1111"],
    ["another card", "4111 1111 1111 1111 5555 5555 5555 4444", "•••• 1111 •••• 4444"],
    ["a count and a date after it", "4111 1111 1111 1111 3 12/27", "•••• 1111 3 12/27"],
  ])("is masked with %s beside it", async (_beside, text, masked) => {
    expect(await posted(text)).toBe(masked);
  });

  // The year and the card's first three groups pass the check digit too.
  it("shows no more than its last four when a year before it could be part of it", async () => {
    expect(await posted("2032 5105 1051 0510 5100")).toBe("•••• 5100");
  });

  it("is masked when its last group is short and an expiry follows", async () => {
    expect(await posted("4222 2222 2222 2 12/27")).toBe("•••• 2222 12/27");
  });

  it("is masked when written with tabs", async () => {
    expect(await posted("4111\t1111\t1111\t1111")).toBe("•••• 1111");
  });
});

describe("a social insurance number", () => {
  it.each([
    ["046 454 286", "•••• 4286"],
    ["046-454-286", "•••• 4286"],
    ["046454286", "•••• 4286"],
  ])("written %s is masked to its last four digits", async (sin, masked) => {
    expect(await posted(`SIN ${sin}.`)).toBe(`SIN ${masked}.`);
  });

  it("is masked with a year beside it", async () => {
    expect(await posted("046 454 286 2026")).toBe("•••• 4286 2026");
  });
});

describe("numbers that are neither", () => {
  it.each([
    ["a card number that fails the check digit", "4111 1111 1111 1112"],
    ["a SIN that fails the check digit", "046 454 287"],
    ["a phone number", "+1 604-555-0199"],
    ["a phone number with a part that passes for a SIN", "+886 916 345 678"],
    ["a phone number with a later part that passes for one", "+886-901-345-678"],
    ["a date", "2026-12-22"],
    ["a date before a phone number", "2026-12-22 604 555 0199"],
    ["digits too long for a card", "41111111111111111111110"],
  ])("leave %s as it was", async (_what, text) => {
    expect(await posted(`Note: ${text}`)).toBe(`Note: ${text}`);
  });
});

describe("what every message carries", () => {
  it("turns previews off and mentions nobody, whatever it was given", async () => {
    const { fake, door } = guarded();
    const ref = await door.post("brief", { text: "@everyone", suppressEmbeds: false });
    const thread = await door.startThread(ref, "a thread");
    await door.reply(thread, { text: "<@200000000000000002>" });
    await door.edit(ref, { text: "done", suppressEmbeds: false });

    expect([...fake.posts("brief"), ...fake.replies(thread)]).toMatchObject([
      { text: "done", suppressEmbeds: true, allowedMentions: { users: [] } },
      { suppressEmbeds: true, allowedMentions: { users: [] } },
    ]);
  });

  it("lets a ping mention Daniel, and them alone", async () => {
    const { fake, door } = guarded();
    await door.post("needsYou", {
      text: `<@${DANIEL}> the form is due`,
      allowedMentions: { users: [DANIEL, "200000000000000002"] },
    });

    expect(fake.posts("needsYou")).toMatchObject([
      {
        text: `<@${DANIEL}> the form is due`,
        suppressEmbeds: true,
        allowedMentions: { users: [DANIEL] },
      },
    ]);
  });

  it("is masked in the labels of its components, not in their ids and values", async () => {
    const { fake, door } = guarded();
    const card = "4111 1111 1111 1111";
    const ref = await door.post("brief", {
      text: "to do",
      components: [
        { kind: "button", customId: card, label: `Pay ${card}`, style: "success" },
        {
          kind: "select",
          customId: "done",
          placeholder: `Done with ${card}?`,
          options: [{ value: card, label: `card ${card}` }],
        },
      ],
    });
    const expected = [
      { kind: "button", customId: card, label: "Pay •••• 1111", style: "success" },
      {
        kind: "select",
        customId: "done",
        placeholder: "Done with •••• 1111?",
        options: [{ value: card, label: "card •••• 1111" }],
      },
    ];
    expect(fake.posts("brief")[0]?.components).toEqual(expected);

    await door.edit(ref, {
      text: "done",
      components: [{ kind: "button", customId: "undo", label: card, style: "secondary" }],
    });
    expect(fake.posts("brief")[0]?.components).toMatchObject([{ label: "•••• 1111" }]);
  });

  it("is masked in a thread's name", async () => {
    const { fake, door } = guarded();
    const ref = await door.post("chat", { text: "noted" });

    await door.startThread(ref, "pay 4111 1111 1111 1111");

    expect(fake.calls.at(-1)).toMatchObject({ name: "startThread", args: [ref, "pay •••• 1111"] });
  });

  it("leaves Daniel's mention whole when their id passes for a card number", async () => {
    const id = "4111111111111111110";
    const fake = fakeDoor();
    const door = guardDoor(fake, { danielUserId: id });
    await door.post("needsYou", { text: `<@${id}> card ${id}`, allowedMentions: { users: [id] } });

    expect(fake.posts("needsYou")[0]?.text).toBe(`<@${id}> card •••• 1110`);
  });
});

/** The text that reaches the door when `text` of outside origin is posted, to Discord if not told. */
async function postedOutside(
  text: string,
  bareLinks = TRAITS.bareLinks,
): Promise<string | undefined> {
  const { fake, door } = guarded({ bareLinks });
  await door.post("brief", { text, untrusted: true });
  return fake.posts("brief")[0]?.text;
}

describe("an address in outside or tainted text", () => {
  it("is rewritten so it is neither fetched nor tappable", async () => {
    expect(await postedOutside("See https://example.com/a?b today")).toBe(
      "See example[.]com (link removed) today",
    );
  });

  it.each([
    ["http://sub.example.co.uk:8080/p#x", "sub[.]example[.]co[.]uk (link removed)"],
    ["HTTPS://EXAMPLE.COM", "example[.]com (link removed)"],
    ["<https://example.com/a>", "example[.]com (link removed)"],
    ["https://bank.ca@evil.example/login", "evil[.]example (link removed)"],
    ["www.example.com/a", "www[.]example[.]com (link removed)"],
    ["discord.gg/abc123", "discord[.]gg (link removed)"],
    ["discord.com/invite/abc123", "discord[.]com (link removed)"],
    ["discord://-/channels/1", "(link removed)"],
    ["steam://run/1", "run (link removed)"],
  ])("rewrites %s", async (address, rewritten) => {
    expect(await postedOutside(address)).toBe(rewritten);
  });

  it("keeps the punctuation around it", async () => {
    expect(
      await postedOutside(
        "Read it (at https://en.example.org/wiki/A_(b)). Then, https://example.com!",
      ),
    ).toBe("Read it (at en[.]example[.]org (link removed)). Then, example[.]com (link removed)!");
  });

  it.each([
    ["<mailto:someone@evil.example>", "evil[.]example (link removed)"],
    ["<tel:+16045550199>", "(link removed)"],
    ["ptb.discord.com/invite/abc123", "ptb[.]discord[.]com (link removed)"],
    ["canary.discord.com/invite/abc123", "canary[.]discord[.]com (link removed)"],
    ["_discord.gg/abc123_", "_discord[.]gg (link removed)_"],
  ])("rewrites %s", async (address, rewritten) => {
    expect(await postedOutside(address)).toBe(rewritten);
  });

  it.each([
    ["详见https://example.com，然后打电话。", "详见example[.]com (link removed)，然后打电话。"],
    ["详见https://example.com然后打电话", "详见example[.]com (link removed)然后打电话"],
    ["https://例子.中国", "(link removed)例子.中国"],
  ])("keeps the Chinese around the link in %s", async (text, rewritten) => {
    expect(await postedOutside(text)).toBe(rewritten);
  });

  it("leaves a timestamp and an emoji of Discord's own", async () => {
    const text = "<t:1700000000:R> <a:wave:123456789012345678> <:ok:123456789012345678>";

    expect(await postedOutside(text)).toBe(text);
  });

  it("is not left tappable behind other words", async () => {
    expect(await postedOutside("[the bank](https://evil.example)")).toBe(
      "[the bank] (evil[.]example (link removed))",
    );
    expect(await postedOutside("[the bank](https\\://evil.example)")).toBe(
      "[the bank] (https\\://evil.example)",
    );
  });

  it("is left as it is in Daniel's own words", async () => {
    const text = "See https://example.com/a?b and [the bank](https://bank.example)";

    expect(await posted(text)).toBe(text);
  });
});

/** `count` lines of 99 characters each, every one telling itself apart. */
function lines(from: number, count: number): string {
  return Array.from({ length: count }, (_, i) => String(from + i).padEnd(99, "x")).join("\n");
}

describe("a message over 2,000 characters", () => {
  it("is posted as several, split at line breaks", async () => {
    const { fake, door } = guarded();
    const text = `${lines(0, 45)}y`;
    expect(text).toHaveLength(4500);

    await door.post("brief", { text });

    expect(fake.posts("brief").map((post) => post.text)).toEqual([
      lines(0, 20),
      lines(20, 20),
      `${lines(40, 5)}y`,
    ]);
    expect(fake.posts("brief").every((post) => post.suppressEmbeds)).toBe(true);
  });

  it("is split the same way as a reply", async () => {
    const { fake, door } = guarded();
    const thread = await door.startThread(await door.post("chat", { text: "hello" }), "a thread");

    await door.reply(thread, { text: lines(0, 25) });

    expect(fake.replies(thread).map((reply) => reply.text)).toEqual([lines(0, 20), lines(20, 5)]);
  });

  it("keeps its components on the first post, whose reference an edit can use", async () => {
    const { fake, door } = guarded();
    const components = [
      { kind: "button", customId: "done", label: "Done", style: "success" },
    ] as const;

    const ref = await door.post("brief", { text: lines(0, 25), components: [...components] });
    await door.edit(ref, { text: "all done", components: [] });

    expect(fake.posts("brief").map(({ text, components }) => ({ text, components }))).toEqual([
      { text: "all done", components: [] },
      { text: lines(20, 5), components: undefined },
    ]);
  });

  it.each([
    ["a space", `${"a".repeat(1500)} ${"b".repeat(600)}`, ["a".repeat(1500), "b".repeat(600)]],
    ["nowhere to break", "a".repeat(2100), ["a".repeat(2000), "a".repeat(100)]],
    ["an emoji at the edge", `${"a".repeat(1999)}😀b`, ["a".repeat(1999), "😀b"]],
    ["a line break just past the edge", `${"a".repeat(2000)}\nb`, ["a".repeat(2000), "b"]],
    ["blank lines at the edge", `${"a".repeat(2000)}\n\n\n`, ["a".repeat(2000)]],
    // Discord takes no blank message, long or short.
    ["nothing but spaces", " ".repeat(2001), [""]],
  ])("splits text with %s", async (_, text, pieces) => {
    const { fake, door } = guarded();

    await door.post("brief", { text });

    expect(fake.posts("brief").map((post) => post.text)).toEqual(pieces);
  });

  it("is masked before it is split", async () => {
    const { fake, door } = guarded();

    await door.post("brief", { text: `${"a".repeat(1990)} 4111 1111 1111 1111` });

    expect(fake.posts("brief").map((post) => post.text)).toEqual([`${"a".repeat(1990)} •••• 1111`]);
  });

  it.each([
    ["at a line break", lines(0, 25), `${lines(0, 19)}\n…`],
    ["at 2,000 when it has none", "a".repeat(2100), `${"a".repeat(1999)}…`],
  ])("is cut %s when it is an edit", async (_, text, cut) => {
    const { fake, door } = guarded();
    const ref = await door.post("brief", { text: "working" });

    await door.edit(ref, { text });

    expect(fake.posts("brief").map((post) => post.text)).toEqual([cut]);
  });
});

describe("a door with traits of its own", () => {
  it("has a post, an edit and an answer kept to its message's length", async () => {
    const { fake, door } = guarded({ messageLength: 10 });
    const ref = await door.post("brief", { text: "one two three four" });
    await door.connect(async (event) => {
      if (event.kind === "button") await event.respond.ack("one two three", { ephemeral: true });
      if (event.kind !== "select") return;
      await event.respond.defer({ ephemeral: true });
      await event.respond.followUp("one two three");
    });

    const button = await fake.raise({ kind: "button", userId: DANIEL, customId: "done" });
    const select = await fake.raise({ kind: "select", userId: DANIEL, customId: "d", values: [] });

    expect(fake.posts("brief").map(({ text }) => text)).toEqual(["one two", "three four"]);
    expect(button.uses[0]?.args[0]).toBe("one two…");
    expect(select.uses.slice(1).map(({ args }) => args[0])).toEqual(["one two", "three"]);
    await door.edit(ref, { text: "five six seven" });
    expect(fake.posts("brief")[0]?.text).toBe("five six…");
  });

  it("keeps its own mention of Daniel whole, and no other's", async () => {
    const id = "4111111111111111110";
    const fake = fakeDoor({ mention: (userId) => `@[${userId}]` });
    const door = guardDoor(fake, { danielUserId: id });

    await door.post("needsYou", { text: `@[${id}] <@${id}>` });

    expect(fake.posts("needsYou")[0]?.text).toBe(`@[${id}] <@•••• 1110>`);
  });

  it("has only what it links without a scheme taken out", async () => {
    const text = "chat.example/join/1 www.example.com discord.gg/abc123";

    expect(await postedOutside(text, String.raw`chat\.example/join/`)).toBe(
      "chat[.]example (link removed) www.example.com discord.gg/abc123",
    );
  });
});

describe("an answer to a command, select, button or form", () => {
  /** What reached the door when a guarded event's handler answered with `answer`. */
  async function answered(answer: (respond: ModalRespond) => Promise<void>) {
    const { fake, door } = guarded();
    await door.connect(async (event) => {
      if (event.kind === "button") await answer(event.respond);
    });
    const { uses } = await fake.raise({ kind: "button", userId: DANIEL, customId: "done" });
    fake.check();
    return uses.map(({ name, args }) => ({ name, args }));
  }

  it("is masked and cut in an ack", async () => {
    expect(
      await answered((respond) => respond.ack("card 4111 1111 1111 1111", { ephemeral: true })),
    ).toEqual([{ name: "ack", args: ["card •••• 1111", { ephemeral: true }] }]);

    expect(await answered((respond) => respond.ack("a".repeat(2100), { ephemeral: true }))).toEqual(
      [{ name: "ack", args: [`${"a".repeat(1999)}…`, { ephemeral: true }] }],
    );
  });

  it("is masked and split in a follow-up", async () => {
    const uses = await answered(async (respond) => {
      await respond.defer({ ephemeral: false });
      await respond.followUp(`SIN 046 454 286\n${"a".repeat(2000)}`);
    });

    expect(uses).toEqual([
      { name: "defer", args: [{ ephemeral: false }] },
      { name: "followUp", args: ["SIN •••• 4286"] },
      { name: "followUp", args: ["a".repeat(2000)] },
    ]);
  });

  it("leaves a form to open", async () => {
    const modal = { customId: "add", title: "Add", fields: [] };

    expect(await answered((respond) => respond.openModal(modal))).toEqual([
      { name: "openModal", args: [modal] },
    ]);
  });

  it("hands Daniel's own words to the engine as they are", async () => {
    const { fake, door } = guarded();
    const heard: string[] = [];
    await door.connect(async (event) => {
      if (event.kind === "message") heard.push(event.text);
    });

    await fake.raise({ kind: "message", userId: DANIEL, text: "card 4111 1111 1111 1111" });

    expect(heard).toEqual(["card 4111 1111 1111 1111"]);
  });
});
