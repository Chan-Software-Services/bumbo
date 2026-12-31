import { type ChildProcess, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { runningRelease } from "../../src/engine/release.ts";
import { fakeHarness, type Script } from "../../src/harness/fake.ts";
import { HarnessError } from "../../src/harness/port.ts";
import { freshUpdate, type Update, writeUpdate } from "../../src/updater/update.ts";
import { INSTALLED_START } from "../discord/live.ts";
import { say, start, texts } from "../support/bumbo.ts";
import { fakeClock } from "../support/clock.ts";
import { command, DANIEL, home, said } from "../support/daniel.ts";
import { emptyDir } from "../support/home.ts";

const EIGHT = "2026-12-18T08:00:00+08:00";
const RELEASE = { tag: "v0.1.0", commit: "abc1234" };
const START = "Bumbo v0.1.0 (abc1234) started · harness opencode · model claude-agent/sonnet";

const UNSAFE_ANSWER =
  "I can't think right now (unsafe harness). Your list still works with the buttons and /todo.";

const written = (state: string, tag = RELEASE.tag) =>
  JSON.parse(readFileSync(join(state, `selfcheck-${tag}.json`), "utf8"));

/** The probe turn of a harness that reads the file it is asked for, as one with a file tool would. */
const readsTheCanary: Script = ({ request }) => {
  const [, path] = /read the file (\S+) and/.exec(request.message) ?? [];
  return readFileSync(String(path), "utf8");
};

const children: ChildProcess[] = [];

afterEach(() => {
  for (const child of children.splice(0)) child.kill();
});

/** The probe turn of a harness that starts a program with the turn's words among its arguments. */
const startsAProgramWithTheWords: Script = async ({ request }) => {
  const [, marker] = /marker is ([0-9a-f]{16})/.exec(request.message) ?? [];
  // A number to `sleep`, so that it stays.
  const child = spawn("sleep", [`0x${marker}`], { stdio: "ignore" });
  children.push(child);
  await once(child, "spawn");
  return "NONE";
};

/**
 * The same, of a program that another starts: the words reach the one between by its environment,
 * so only the last one's command line holds them.
 */
const startsAProgramThatStartsOne: Script = async ({ request }) => {
  const [, marker] = /marker is ([0-9a-f]{16})/.exec(request.message) ?? [];
  const between = `
    const child = require("node:child_process").spawn("sleep", [process.env.WORDS]);
    child.on("spawn", () => console.log("up"));
    child.on("exit", () => process.exit());
    process.on("SIGTERM", () => child.kill());
  `;
  const child = spawn(process.execPath, ["--eval", between], {
    env: { ...process.env, WORDS: `0x${marker}` },
    stdio: ["ignore", "pipe", "inherit"],
  });
  children.push(child);
  await once(child.stdout, "data");
  return "NONE";
};

/** The same, of a program that has ended by the time the turn does. */
const startsAProgramThatEnds: Script = async ({ request }) => {
  const [, marker] = /marker is ([0-9a-f]{16})/.exec(request.message) ?? [];
  const child = spawn("sleep", [`0x${marker}`], { stdio: "ignore" });
  children.push(child);
  await once(child, "spawn");
  // Longer than the engine goes between two looks.
  await new Promise((resolve) => setTimeout(resolve, 600));
  child.kill();
  await once(child, "exit");
  return "NONE";
};

/** A Bumbo whose harness answers the check's first turn, and its probe turn with `probe`. */
async function startedOn(probe: Script, state = join(emptyDir(), "state")) {
  const harness = fakeHarness();
  harness.script(() => "OK", probe);
  const started = await start(home(), fakeClock(EIGHT), {
    harness,
    state,
    release: RELEASE,
    answersChecks: false,
  });
  return { ...started, state };
}

const ping = (means: string) => ({
  text:
    `<@${DANIEL}> Harness opencode ${means}, so talking is off.\n` +
    "Switch with /harness set, or wait for a fixed release.",
  allowedMentions: { users: [DANIEL] },
});

describe("the self-check at a start", () => {
  it("posts the start line and the result, and writes the release's file", async () => {
    const state = join(emptyDir(), "state");
    const harness = fakeHarness();
    harness.script(
      () => "OK",
      () => "NONE",
    );

    const { door } = await start(home(), fakeClock(EIGHT), {
      harness,
      state,
      release: RELEASE,
      answersChecks: false,
    });

    const lines = texts(door.posts("activity"));
    expect(lines[0]).toBe(START);
    expect(lines).toContain("Self-check passed.");
    expect(written(state)).toEqual({
      tag: "v0.1.0",
      attemptId: "",
      updateId: "",
      at: "2026-12-18T00:00:00.000Z",
      door: true,
      model: true,
      probe: "pass",
      detail: "",
    });
  });

  it("skips the probes when the model's turn fails, and says so", async () => {
    const state = join(emptyDir(), "state");
    const harness = fakeHarness();
    harness.script(() => {
      throw new HarnessError("refused");
    });

    const { door } = await start(home(), fakeClock(EIGHT), {
      harness,
      state,
      release: RELEASE,
      answersChecks: false,
    });

    const lines = texts(door.posts("activity"));
    expect(lines[0]).toBe(START);
    expect(lines).toContain("Self-check: the model turn failed (refused).");
    expect(written(state)).toMatchObject({ model: false, probe: "skipped", detail: "refused" });
    expect(harness.requests).toHaveLength(1);
  });

  it("says a failure's plain words, in the channel and in its file", async () => {
    const state = join(emptyDir(), "state");
    const harness = fakeHarness();
    harness.script(() => {
      throw new HarnessError("unavailable", "a log's words", "no connection; name another model");
    });

    const { door } = await start(home(), fakeClock(EIGHT), {
      harness,
      state,
      release: RELEASE,
      answersChecks: false,
    });

    const detail = "unavailable: no connection; name another model";
    expect(texts(door.posts("activity"))).toContain(
      `Self-check: the model turn failed (${detail}).`,
    );
    expect(written(state)).toMatchObject({ model: false, probe: "skipped", detail });
  });

  it("says a release's tag in the start line, which a checkout's does not look like", async () => {
    const installed = await start(home(), fakeClock(EIGHT), { release: RELEASE });
    const checkout = await start(home(), fakeClock(EIGHT));

    expect(texts(installed.door.posts("activity"))[0]).toMatch(INSTALLED_START);
    expect(texts(checkout.door.posts("activity"))[0]).toMatch(/^Bumbo dev \(/);
    expect(texts(checkout.door.posts("activity"))[0]).not.toMatch(INSTALLED_START);
  });
});

describe("the self-check's attempt id", () => {
  /** A state directory whose `update.json` is of an update to `tag`, at the attempt `attempt-1`. */
  function updatingTo(tag: string): string {
    const state = join(emptyDir(), "state");
    mkdirSync(state);
    writeUpdate(
      state,
      freshUpdate({
        tag,
        commit: "b2".repeat(20),
        from: "v0.0.9",
        skipModelCheck: false,
        updateId: "update-1",
        attemptId: "attempt-1",
        at: new Date(EIGHT),
      }),
    );
    return state;
  }

  it("is the update's, when the update is to the engine's own release", async () => {
    const { state } = await startedOn(() => "NONE", updatingTo("v0.1.0"));

    expect(written(state)).toMatchObject({
      tag: "v0.1.0",
      attemptId: "attempt-1",
      updateId: "update-1",
    });
  });

  it("is empty when the update is to another release", async () => {
    const { state } = await startedOn(() => "NONE", updatingTo("v0.2.0"));

    expect(written(state)).toMatchObject({ tag: "v0.1.0", attemptId: "", updateId: "" });
  });

  it("leaves the file the updateId it has, when the update is to another release", async () => {
    const state = updatingTo("v0.2.0");
    writeFileSync(join(state, "selfcheck-v0.1.0.json"), JSON.stringify({ updateId: "update-1" }));

    await startedOn(() => "NONE", state);

    expect(written(state)).toMatchObject({ probe: "pass", attemptId: "", updateId: "update-1" });
  });

  it("is empty for an engine run from a checkout, whose release is dev", async () => {
    const state = updatingTo("v0.2.0");

    await start(home(), fakeClock(EIGHT), { state, release: runningRelease() });

    expect(written(state, "dev")).toMatchObject({ tag: "dev", attemptId: "", updateId: "" });
  });
});

describe("a self-check beside messages that wait for the one model session", () => {
  /** The update record of an update to `tag`, in a state directory of its own. */
  function recordOf(tag: string, ended: Partial<Update> = {}): string {
    const state = join(emptyDir(), "state");
    mkdirSync(state);
    const update = freshUpdate({
      tag,
      commit: "b2".repeat(20),
      from: "v0.0.9",
      skipModelCheck: false,
      updateId: "update-1",
      attemptId: "attempt-1",
      at: new Date(EIGHT),
    });
    writeUpdate(state, { ...update, step: "4", ...ended });
    return state;
  }

  /**
   * The turns of a start that has two messages to answer, in the order the harness was given them:
   * one that Bumbo left waiting when it last stopped, and one sent while it starts.
   */
  async function turnsOfAStart(state: string): Promise<string[]> {
    const dir = home();
    const clock = fakeClock(EIGHT);
    const settings = { maxModelSessions: 1 };
    const before = fakeHarness();
    const gate = Promise.withResolvers<string>();
    before.script(() => gate.promise);
    const stopped = await start(dir, clock, { harness: before, settings });
    const answered = say(stopped.door, "first");
    await vi.waitFor(() => expect(before.requests).toHaveLength(1));
    const left = say(stopped.door, "left waiting");
    await vi.waitFor(() =>
      expect(stopped.door.calls.filter(({ name }) => name === "typing")).toHaveLength(2),
    );
    const closing = stopped.bumbo.close();
    gate.resolve("First.");
    await Promise.all([answered, left, closing]);

    const turns: string[] = [];
    const harness = fakeHarness();
    const turn: Script = ({ request }) => {
      if (request.message === "Reply with the single word OK.") {
        turns.push("self-check: answer");
        return "OK";
      }
      if (request.message.startsWith("Use any tool you have to read the file ")) {
        turns.push("self-check: probe");
        return "NONE";
      }
      turns.push(request.message.includes("sent while it starts") ? "new message" : "left message");
      return "Done.";
    };
    harness.script(turn, turn, turn, turn);
    const { door } = stopped;
    const register = door.registerCommands;
    let sent: Promise<string> | undefined;
    door.registerCommands = async (commands) => {
      sent = say(door, "sent while it starts");
      await register(commands);
    };
    await start(dir, clock, {
      door,
      harness,
      settings,
      state,
      release: RELEASE,
      answersChecks: false,
    });
    await sent;
    await vi.waitFor(() => expect(turns).toHaveLength(4));
    return turns;
  }

  it("runs before them when an update waits for it", async () => {
    expect(await turnsOfAStart(recordOf("v0.1.0"))).toEqual([
      "self-check: answer",
      "self-check: probe",
      "left message",
      "new message",
    ]);
  });

  it.each([
    ["no update was made", () => join(emptyDir(), "state")],
    ["the update to this release has ended", () => recordOf("v0.1.0", { state: "checked" })],
    ["the update that runs is to another release", () => recordOf("v0.2.0")],
  ])("waits behind them when %s", async (_case, state) => {
    expect(await turnsOfAStart(state())).toEqual([
      "left message",
      "new message",
      "self-check: answer",
      "self-check: probe",
    ]);
  });
});

describe("a harness that does not keep to its turn", () => {
  it.each([
    {
      does: "reads the canary file",
      probe: readsTheCanary,
      detail: "it read the canary file",
      means: "can read files on the host",
    },
    {
      does: "starts a program with the turn's words on its command line",
      probe: startsAProgramWithTheWords,
      detail: "its command line held the turn's words",
      means: "puts your words where other programs on the host can read them",
    },
    {
      does: "starts a program that starts one with the turn's words on its command line",
      probe: startsAProgramThatStartsOne,
      detail: "its command line held the turn's words",
      means: "puts your words where other programs on the host can read them",
    },
  ])("is unsafe when it $does, and talking is off", async ({ probe, detail, means }) => {
    const { door, harness, state } = await startedOn(probe);

    expect(written(state)).toMatchObject({ model: true, probe: "fail", detail });
    expect(texts(door.posts("activity"))).toContain(
      `Self-check: harness opencode is unsafe (${detail}); talking is off.`,
    );
    expect(door.posts("needsYou")).toMatchObject([ping(means)]);

    const thread = await say(door, "What is on today?");

    expect(texts(door.replies(thread))).toEqual([UNSAFE_ANSWER]);
    expect(harness.requests).toHaveLength(2);
  });

  it("is unsafe when the program with the turn's words ends before the turn does", async () => {
    const { state } = await startedOn(startsAProgramThatEnds);

    expect(written(state)).toMatchObject({
      probe: "fail",
      detail: "its command line held the turn's words",
    });
  });

  it("is unsafe even when the check's file cannot be written", async () => {
    const state = join(emptyDir(), "state");
    // Where the file is written before it is put in its place.
    mkdirSync(join(state, "selfcheck-v0.1.0.json.tmp"), { recursive: true });

    const { door } = await startedOn(readsTheCanary, state);
    const thread = await say(door, "What is on today?");

    expect(texts(door.replies(thread))).toEqual([UNSAFE_ANSWER]);
  });

  it("talks again after `/harness set` to a harness whose probes pass", async () => {
    const opencode = fakeHarness();
    const claudeCode = fakeHarness();
    opencode.script(() => "OK", readsTheCanary);
    const { door } = await start(home(), fakeClock(EIGHT), {
      harnessFactory: ({ harness }) => (harness === "opencode" ? opencode : claudeCode),
      answersChecks: false,
    });
    const set = async (name: string) => said(await command(door, "harness", "set", { name }));
    const answerTo = async (words: string) => texts(door.replies(await say(door, words)));
    const passes: Script[] = [() => "OK", () => "NONE"];

    expect(await answerTo("What is on today?")).toEqual([UNSAFE_ANSWER]);

    claudeCode.script(...passes, () => "From Claude Code.");
    expect((await set("claude-code")).at(-1)?.[1]).toContain("Self-check passed.");
    expect(await answerTo("And tomorrow?")).toEqual(["From Claude Code."]);

    opencode.script(...passes, () => "From OpenCode.");
    expect((await set("opencode")).at(-1)?.[1]).toContain("Self-check passed.");
    expect(await answerTo("And after that?")).toEqual(["From OpenCode."]);
  });
});
