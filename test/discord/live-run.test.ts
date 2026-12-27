import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { COMMANDS } from "../../src/door/commands.ts";
import { type FakeDiscord, type FakeServer, fakeDiscord } from "./fake-discord.ts";
import { tokenFileIn } from "./token-file.ts";

// A plain script on the live door, run as a child against a stand-in for Discord on this
// machine: nothing here reaches Discord, and the token is a made-up one in a temporary file.
let discord: FakeDiscord;
let server: FakeServer;
let dir: string;

beforeEach(async () => {
  discord = await fakeDiscord();
  server = discord.server();
  dir = mkdtempSync(join(tmpdir(), "bumbo-live-"));
});

afterEach(async () => {
  await discord.close();
  rmSync(dir, { recursive: true });
});

interface Ended {
  code: number | null;
  output: string;
}

/** Starts the script; `posted` settles once it has posted, and `ended` when it is gone. */
function script(mode: "ends" | "throws" | "waits" | "sends") {
  const tokenFile = tokenFileIn(dir, `${discord.token}\n`);
  const child = spawn(
    process.execPath,
    [join(import.meta.dirname, "live-child.ts"), tokenFile, discord.api, mode],
    { stdio: ["ignore", "pipe", "pipe"] },
  );
  let output = "";
  const ended = new Promise<Ended>((resolve) => {
    child.on("close", (code) => resolve({ code, output }));
  });
  const posted = new Promise<void>((resolve, reject) => {
    const hear = (chunk: Buffer) => {
      output += chunk;
      if (/^posted$/m.test(output)) resolve();
    };
    child.stdout.on("data", hear);
    child.stderr.on("data", hear);
    void ended.then(() => reject(new Error(`The script ended before it posted:\n${output}`)));
  });
  // A test that does not wait for the post is not failed by its absence.
  posted.catch(() => {});
  return { child, posted, ended, said: () => output };
}

/** Everything of the bot's that the server still holds. */
const left = () => ({
  messages: Object.values(server.channels).flatMap((id) =>
    discord.messages(id).map(({ content }) => content),
  ),
  threads: discord.threads().map(({ name }) => name),
  commands: discord.commands(server.guildId).length,
});

const NOTHING = { messages: [], threads: [], commands: 0 };

describe("a plain script on the live door", () => {
  it("cleans up when it ends", async () => {
    const { posted, ended } = script("ends");
    await posted;
    const { code, output } = await ended;

    expect(output).toBe("posted\n");
    expect(code).toBe(0);
    expect(left()).toEqual(NOTHING);
  });

  it("cleans up when its run throws, says why and exits 1", async () => {
    const { posted, ended } = script("throws");
    await posted;
    const { code, output } = await ended;

    expect(output).toBe("posted\nThe made-up run went wrong.\n");
    expect(code).toBe(1);
    expect(left()).toEqual(NOTHING);
  });

  it.each(["SIGINT", "SIGTERM"] as const)("cleans up when it gets %s", async (signal) => {
    const { child, posted, ended } = script("waits");
    await posted;
    expect(left()).toEqual({
      messages: ["[test] A made-up day."],
      threads: ["[test] A made-up thread"],
      commands: COMMANDS.length,
    });

    child.kill(signal);
    const { code, output } = await ended;

    expect(code).toBe(1);
    expect(left()).toEqual(NOTHING);
    expect(output).not.toContain(discord.token);
  });

  it("takes away what it was still sending when the signal came", async () => {
    const late = new RegExp(`^/channels/${server.channels.chat}/messages$`);
    discord.slow("POST", late, 500);
    const { child, posted, ended } = script("sends");
    await posted;
    await expect
      .poll(
        () => discord.requests.some(({ method, path }) => method === "POST" && late.test(path)),
        { timeout: 5000 },
      )
      .toBe(true);

    child.kill("SIGTERM");
    const { code } = await ended;
    // Long enough for the late line to land, had the script gone without waiting for it.
    await new Promise((resolve) => setTimeout(resolve, 600));

    expect(code).toBe(1);
    expect(left()).toEqual(NOTHING);
  });

  // The stand-in holds the gateway's address and the clean-up's last step, and lets each go only
  // when the script has got as far as the case needs, so no two delays decide what happens first.
  it("leaves nothing when the signal comes while it connects", async () => {
    const gatewayAsked = /^\/gateway\/bot$/;
    const commandsPut = /\/commands$/;
    const askedSince = (start: number, path: RegExp) => () =>
      discord.requests.slice(start).some((each) => path.test(each.path));
    const answerGateway = discord.hold("GET", gatewayAsked);
    const { child, ended, said } = script("waits");
    await expect.poll(askedSince(0, gatewayAsked), { timeout: 10_000 }).toBe(true);
    // Held only from here: the door's opening clean-up puts the commands too.
    const answerCleanUp = discord.hold("PUT", commandsPut);
    const sent = discord.requests.length;

    child.kill("SIGTERM");
    // The clean-up is under way, so the door is marked closed.
    await expect.poll(askedSince(sent, commandsPut), { timeout: 10_000 }).toBe(true);
    answerGateway();
    // With the clean-up held, the script cannot end before it has said why it did not connect,
    // and would have the time to post, were it to go on.
    const closed = "Discord login failed: The Discord door was closed while it connected.\n";
    await expect.poll(said, { timeout: 10_000 }).toBe(closed);
    answerCleanUp();
    const { code, output } = await ended;

    expect(left()).toEqual(NOTHING);
    expect(discord.open).toBe(0);
    expect(output).toBe(closed);
    expect(code).toBe(1);
  });

  it("prints the line of a refused run and exits 1, having asked and no more", async () => {
    discord.say(server.channels.activity, "[test] A leftover post.");
    discord.say(server.channels.activity, "Bumbo v0.1.0 (abc1234) started", {
      at: "2027-01-05T12:00:00.000Z",
    });

    const { code, output } = await script("ends").ended;

    expect(output).toBe(
      "Bumbo is installed (it started as v0.1.0 on 2027-01-05): live tests run only before the install (docs/adr/0008).\n",
    );
    expect(code).toBe(1);
    expect(discord.requests.filter(({ method }) => method !== "GET")).toEqual([]);
    expect(discord.connections).toBe(0);
  });

  it("names what its clean-up could not take away and exits 1", async () => {
    discord.fail("DELETE", /\/messages\/\d+$/, 403);

    const { code, output } = await script("ends").ended;

    expect(output).toBe(
      'posted\nThe clean-up could not take away:\n- the message "[test] A made-up day." in #activity (Discord answered 403)\n',
    );
    expect(code).toBe(1);
  });
});
