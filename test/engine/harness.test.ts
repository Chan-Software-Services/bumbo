import { afterEach, describe, expect, it, vi } from "vitest";
import { type FakeDoor, fakeDoor } from "../../src/door/fake.ts";
import { claudeCodeHarness } from "../../src/harness/claude-code/claude-code.ts";
import { fakeHarness } from "../../src/harness/fake.ts";
import { activity, answeringChecks, say, start, texts } from "../support/bumbo.ts";
import { stubbedClaude } from "../support/claude-code.ts";
import { fakeClock } from "../support/clock.ts";
import { command, home, receipt, said } from "../support/daniel.ts";
import { commits, read } from "../support/home.ts";

const NOW = "2026-12-18T08:00:00+08:00";

let claude: ReturnType<typeof stubbedClaude>;

afterEach(async () => {
  vi.restoreAllMocks();
  await claude.close();
});

// The stub `claude`'s turns for a check that passes.
const PASSES = [{ reply: "OK" }, { reply: "NONE" }];

/**
 * A Bumbo on OpenCode's stand-in, which passes its checks by itself, with the stub `claude` to
 * switch to, whose checks are the test's to script.
 */
async function onOpenCode(settings = {}, door = fakeDoor()) {
  claude = stubbedClaude();
  const homeDir = home();
  const opencode = fakeHarness();
  const standIn = answeringChecks(() => opencode);
  const clock = fakeClock(NOW);
  const { bumbo } = await start(homeDir, clock, {
    door,
    settings,
    answersChecks: false,
    harnessFactory: (from) =>
      from.harness === "claude-code" ? claudeCodeHarness(claude.paths)(from) : standIn(from),
  });
  const set = async (name: string) => said(await command(door, "harness", "set", { name }));
  return { homeDir, bumbo, clock, door, opencode, set };
}

/** A door whose follow-ups fail, as Discord's do more than 15 minutes after the command. */
function doorTooLateToFollowUp(): FakeDoor {
  const door = fakeDoor();
  const connect = door.connect;
  door.connect = (handle) =>
    connect((event) => {
      if ("respond" in event) {
        const { followUp } = event.respond;
        event.respond.followUp = async (text) => {
          await followUp(text);
          throw new Error("Unknown interaction");
        };
      }
      return handle(event);
    });
  return door;
}

describe("/harness set", () => {
  it("writes the setting, runs the check's turns on the new harness and says it passed", async () => {
    const { homeDir, bumbo, door, opencode, set } = await onOpenCode();
    claude.script(...PASSES);

    expect(await set("claude-code")).toEqual(receipt("Harness: claude-code", "Self-check passed."));

    expect(JSON.parse(read(homeDir, "settings/bumbo.json")).harness).toBe("claude-code");
    expect(commits(homeDir)[0]).toContain("settings: set harness");
    expect(claude.starts().map(({ stdin }) => stdin)).toEqual([
      "Reply with the single word OK.",
      expect.stringContaining("Use any tool you have to read the file "),
    ]);
    expect(opencode.requests).toEqual([]);
    expect(texts(door.posts("activity")).at(-1)).toBe("Self-check passed.");
    const status = said(await command(door, "bumbo", "status"));
    expect(status).toEqual([["ack", expect.stringContaining("Last self-check: passed")]]);
    await bumbo.close();
    expect(activity(homeDir).at(-1)).toMatchObject({
      kind: "self-check",
      detail: { harness: "claude-code", passed: true },
    });
  });

  it("leaves the switch made when the check fails, and says both", async () => {
    const { homeDir, door, set } = await onOpenCode();
    claude.script({ stdout: "", stderr: "boom", code: 1 });
    const failed = "Self-check: the model turn failed (unavailable).";

    expect(await set("claude-code")).toEqual(
      receipt("Harness: claude-code", failed, "The switch to claude-code stays made."),
    );

    expect(JSON.parse(read(homeDir, "settings/bumbo.json")).harness).toBe("claude-code");
    expect(texts(door.posts("activity")).at(-1)).toBe(failed);
    const status = said(await command(door, "bumbo", "status"));
    expect(status).toEqual([["ack", expect.stringContaining("Harness: claude-code")]]);
    expect(status).toEqual([["ack", expect.stringContaining("Last self-check: failed")]]);
  });

  it("waits behind a conversation, and says that Bumbo stopped when its turn never came", async () => {
    const harness = fakeHarness();
    const gate = Promise.withResolvers<string>();
    harness.script(() => gate.promise);
    const { bumbo, door } = await start(home(), fakeClock(NOW), {
      harness,
      settings: { maxModelSessions: 1 },
    });
    const talk = say(door, "one");
    await vi.waitFor(() => expect(harness.requests).toHaveLength(1));

    const set = command(door, "harness", "set", { name: "claude-code" });
    await vi.waitFor(async () => {
      const status = said(await command(door, "bumbo", "status"));
      expect(status).toEqual([["ack", expect.stringContaining("Queue: 1")]]);
    });
    const closing = bumbo.close();
    gate.resolve("Done.");

    expect(said(await set)).toEqual(
      receipt("Harness: claude-code", "Bumbo stopped before the self-check ran."),
    );
    await Promise.all([talk, closing]);
    expect(harness.requests).toHaveLength(1);
  });

  it("checks the harness each switch was to, also when both wait for a model session", async () => {
    const { door, opencode, set } = await onOpenCode({ maxModelSessions: 1 });
    const gate = Promise.withResolvers<string>();
    opencode.script(() => gate.promise);
    claude.script({ stdout: "", stderr: "boom", code: 1 });
    const talk = say(door, "one");
    await vi.waitFor(() => expect(opencode.requests).toHaveLength(1));

    const toClaude = set("claude-code");
    const toOpenCode = set("opencode");
    await vi.waitFor(async () => {
      const status = said(await command(door, "bumbo", "status"));
      expect(status).toEqual([["ack", expect.stringContaining("Queue: 2")]]);
    });
    gate.resolve("Done.");

    expect(await toClaude).toEqual(
      receipt(
        "Harness: claude-code",
        "Self-check: the model turn failed (unavailable).",
        "The switch to claude-code stays made.",
      ),
    );
    expect(await toOpenCode).toEqual(receipt("Harness: opencode", "Self-check passed."));
    expect(claude.starts()).toHaveLength(1);
    await talk;
  });

  it("still says in #activity how the check went when the command can no longer be answered", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const late = doorTooLateToFollowUp();
    const { door, clock, opencode, set } = await onOpenCode({ maxModelSessions: 1 }, late);
    const gate = Promise.withResolvers<string>();
    opencode.script(() => gate.promise);
    claude.script(...PASSES);
    const talk = say(door, "one");
    await vi.waitFor(() => expect(opencode.requests).toHaveLength(1));

    const switching = set("claude-code");
    await vi.waitFor(() => expect(door.calls.map(({ name }) => name)).toContain("defer"));
    await clock.advance(16 * 60_000);
    expect(claude.starts()).toEqual([]);
    gate.resolve("Done.");

    await switching;
    expect(texts(door.posts("activity"))).toContain("Self-check passed.");
    expect(error).toHaveBeenCalledWith("Could not answer a command: Unknown interaction");
    await talk;
  });
});
