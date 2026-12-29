import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DISCORD } from "../../src/door/discord/kind.ts";
import { openHome } from "../../src/home/home.ts";
import type { SettingsInput } from "../../src/home/settings.ts";
import { DANIEL } from "../support/daniel.ts";
import { freshHome } from "../support/home.ts";
import { type FakeDiscord, fakeDiscord } from "./fake-discord.ts";

let discord: FakeDiscord;

beforeEach(async () => {
  discord = await fakeDiscord();
});

afterEach(async () => {
  await discord.close();
});

/** Opens the door on a home of these settings, with the token under the name the kind gives it. */
function open(given: SettingsInput = {}) {
  const home = openHome(freshHome(given), DISCORD.checkIds);
  const secrets: Record<string, string> = { DISCORD_TOKEN: discord.token };
  const door = DISCORD.open({
    secret: (name) => secrets[name] ?? "",
    settings: home.settings,
    save: (found) => home.save(found),
    address: discord.api,
  });
  return { door, home };
}

describe("the Discord door's kind", () => {
  it("names the one secret it has", () => {
    expect(DISCORD.secrets).toEqual(["DISCORD_TOKEN"]);
  });

  it("opens a door that connects with the secret and saves the server and channels it finds", async () => {
    const guildId = discord.guild();
    const channels = {
      brief: discord.channel(guildId, "brief"),
      needsYou: discord.channel(guildId, "needs-you"),
      chat: discord.channel(guildId, "chat"),
      activity: discord.channel(guildId, "activity"),
    };
    const { door, home } = open({ danielUserId: DANIEL });

    await door.connect(async () => {});
    await door.close();

    expect(home.settings).toMatchObject({ guildId, channels });
  });

  it.each<[key: string, settings: SettingsInput]>([
    ["danielUserId", { danielUserId: "@daniel" }],
    ["guildId", { guildId: "bumbo" }],
    ["channels.brief", { channels: { brief: "#brief" } }],
    ["channels.needsYou", { channels: { needsYou: "1000x" } }],
    ["channels.chat", { channels: { chat: "-1" } }],
    ["channels.activity", { channels: { activity: "1.5" } }],
  ])("refuses a %s that is not digits, naming the key", (key, settings) => {
    expect(() => open(settings)).toThrow(
      expect.objectContaining({
        name: "SettingsError",
        message: `settings/bumbo.json: ${key}: not a Discord id`,
      }),
    );
  });

  it("names every id it refuses", () => {
    expect(() => open({ danielUserId: "@daniel", channels: { chat: "#chat" } })).toThrow(
      "settings/bumbo.json: danielUserId: not a Discord id; channels.chat: not a Discord id",
    );
  });
});
