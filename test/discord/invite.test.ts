import { PermissionsBitField } from "discord.js";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { inviteUrl } from "../../src/door/discord/invite.ts";
import { type FakeDiscord, fakeDiscord } from "./fake-discord.ts";

let discord: FakeDiscord;

beforeEach(async () => {
  discord = await fakeDiscord();
});

afterEach(async () => {
  await discord.close();
});

describe("the invite link", () => {
  it("asks for the bot and its commands, with the spec's permissions and no other", async () => {
    const url = new URL(await inviteUrl({ token: discord.token, rest: discord.api }));

    expect(`${url.origin}${url.pathname}`).toBe("https://discord.com/oauth2/authorize");
    expect(Object.fromEntries(url.searchParams)).toEqual({
      client_id: discord.applicationId,
      scope: "bot applications.commands",
      permissions: "328565066752",
    });
    const asked = new PermissionsBitField(BigInt(url.searchParams.get("permissions") ?? 0));
    expect(asked.toArray().sort()).toEqual([
      "CreatePublicThreads",
      "ManageThreads",
      "ReadMessageHistory",
      "SendMessages",
      "SendMessagesInThreads",
      "UseApplicationCommands",
      "ViewChannel",
    ]);
  });

  it("asks Discord whose bot the token is, and nothing else", async () => {
    await inviteUrl({ token: discord.token, rest: discord.api });

    expect(discord.requests).toEqual([
      { method: "GET", path: "/applications/@me", body: undefined },
    ]);
    expect(discord.connections).toBe(0);
  });

  it("says so when Discord does not take the token", async () => {
    await expect(inviteUrl({ token: "made-up-wrong-token", rest: discord.api })).rejects.toThrow(
      "Discord did not take the bot token.",
    );
  });
});
