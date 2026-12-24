import { spawn } from "node:child_process";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type FakeDiscord, type FakeHome, fakeDiscord } from "./fake-discord.ts";

// The live contract run as `npm test` and `npm run test:live-discord` each start it, as a Vitest
// run of its own, through live-stand-in.ts: turned to a stand-in for Discord on this machine, so
// nothing here reaches Discord.
const ROOT = join(import.meta.dirname, "..", "..");

let discord: FakeDiscord;
let home: FakeHome;
let dir: string;

beforeEach(async () => {
  discord = await fakeDiscord();
  home = discord.home();
  dir = mkdtempSync(join(tmpdir(), "bumbo-live-"));
});

afterEach(async () => {
  await discord.close();
  rmSync(dir, { recursive: true });
});

/** Starts the run with a token file in place, as `npm test` does or as `npm run test:live-discord`. */
function start(...mode: string[]) {
  const tokenFile = join(dir, "discord-token");
  writeFileSync(tokenFile, `${discord.token}\n`);
  chmodSync(tokenFile, 0o600);
  // The run is its own, not a worker of this one.
  const own = Object.entries(process.env).filter(([name]) => !name.startsWith("VITEST"));
  const child = spawn(
    process.execPath,
    [
      "node_modules/vitest/vitest.mjs",
      "run",
      "--config",
      "test/discord/live-stand-in.config.ts",
      ...mode,
    ],
    {
      cwd: ROOT,
      stdio: ["ignore", "pipe", "pipe"],
      env: {
        ...Object.fromEntries(own),
        NO_COLOR: "1",
        BUMBO_LIVE_TOKEN_FILE: tokenFile,
        BUMBO_LIVE_REST: discord.api,
      },
    },
  );
  let output = "";
  child.stdout.on("data", (chunk) => {
    output += chunk;
  });
  child.stderr.on("data", (chunk) => {
    output += chunk;
  });
  // The stand-in answers from this process, so the run is waited for, not blocked on.
  const ended = new Promise<{ status: number | null; output: string }>((resolve, reject) => {
    child.on("error", reject);
    child.on("close", (status) => resolve({ status, output }));
  });
  return { child, ended };
}

const vitest = (...mode: string[]) => start(...mode).ended;

/** Everything the server still holds of the bot's. */
const left = () => ({
  messages: Object.values(home.channels).flatMap((id) =>
    discord.messages(id).map(({ content }) => content),
  ),
  threads: discord.threads().map(({ name }) => name),
  commands: discord.commands(home.guildId).length,
});

describe("the live contract run", () => {
  it("is left out of `npm test`, which asks Discord nothing", async () => {
    const { status, output } = await vitest();

    expect(output).toMatch(/Tests\s+1 skipped \(1\)/);
    expect(status).toBe(0);
    expect(discord.requests).toEqual([]);
    expect(discord.connections).toBe(0);
  });

  it("runs the door contract by `npm run test:live-discord`, and leaves nothing behind", async () => {
    const { status, output } = await vitest("--mode", "live-discord");

    expect(output).toMatch(/Tests\s+7 passed \(7\)/);
    expect(status).toBe(0);
    expect(discord.connections).toBe(1);
    expect(left()).toEqual({ messages: [], threads: [], commands: 0 });
    expect(output).not.toContain(discord.token);
  });

  it("has what a signal cut short taken away by the next run's start", async () => {
    const cut = start("--mode", "live-discord");
    await expect
      .poll(() => discord.requests.some(({ method }) => method === "POST"), { timeout: 20_000 })
      .toBe(true);
    cut.child.kill("SIGTERM");
    await cut.ended;

    const { status, output } = await vitest("--mode", "live-discord");

    expect(output).toMatch(/Tests\s+7 passed \(7\)/);
    expect(status).toBe(0);
    expect(left()).toEqual({ messages: [], threads: [], commands: 0 });
  });

  it("fails when it is refused, having asked and no more", async () => {
    discord.say(home.channels.activity, "[test] A leftover post.");
    discord.say(home.channels.activity, "Bumbo v0.1.0 (abc1234) started", {
      at: "2027-01-05T12:00:00.000Z",
    });

    const { status, output } = await vitest("--mode", "live-discord");

    expect(output).toContain(
      "Bumbo is installed (it started as v0.1.0 on 2027-01-05): live tests run only before the install (docs/adr/0008).",
    );
    expect(output).toMatch(/Test Files\s+1 failed \(1\)/);
    expect(output).not.toMatch(/\d+ passed/);
    expect(status).toBe(1);
    expect(discord.requests.filter(({ method }) => method !== "GET")).toEqual([]);
    expect(discord.connections).toBe(0);
    expect(output).not.toContain(discord.token);
  });
});
