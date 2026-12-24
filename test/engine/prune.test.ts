import {
  chmodSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";
import { claudeCodeHarness } from "../../src/harness/claude-code/claude-code.ts";
import { say, start, texts } from "../support/bumbo.ts";
import { stubbedClaude } from "../support/claude-code.ts";
import { fakeClock } from "../support/clock.ts";
import { DANIEL } from "../support/daniel.ts";
import { emptyDir, freshHome } from "../support/home.ts";

const NOW = "2026-12-23T12:00:00+08:00";
const SIX_DAYS_OLD = "2026-12-17T12:00:00+08:00";
const EIGHT_DAYS_OLD = "2026-12-15T12:00:00+08:00";

function writtenAt(path: string, time: string): void {
  utimesSync(path, new Date(time), new Date(time));
}

/** Files under `root`, each last written at its time. */
function filesIn(root: string, files: Record<string, string>): void {
  for (const [name, time] of Object.entries(files)) {
    mkdirSync(dirname(join(root, name)), { recursive: true });
    writeFileSync(join(root, name), "a session\n");
    writtenAt(join(root, name), time);
  }
}

const under = (root: string) => readdirSync(root, { recursive: true, encoding: "utf8" }).sort();

const sessionDirs = () => ({ claudeCode: emptyDir(), opencode: emptyDir() });

describe("the daily prune", () => {
  it("deletes Claude Code's session files not written for 7 days, and keeps newer ones", async () => {
    const sessions = sessionDirs();
    filesIn(sessions.claudeCode, {
      "conversation-1/old.jsonl": EIGHT_DAYS_OLD,
      "conversation-1/old/tool-results/result.txt": EIGHT_DAYS_OLD,
      "conversation-1/new.jsonl": SIX_DAYS_OLD,
      "conversation-2/old.jsonl": EIGHT_DAYS_OLD,
    });

    await start(freshHome(), fakeClock(NOW), { sessions });

    expect(under(sessions.claudeCode)).toEqual(["conversation-1", "conversation-1/new.jsonl"]);
  });

  it("deletes OpenCode's week databases not written for 7 days, each with what goes with it", async () => {
    const sessions = sessionDirs();
    filesIn(sessions.opencode, {
      "opencode-2026-W49.db": EIGHT_DAYS_OLD,
      "opencode-2026-W49.db-wal": EIGHT_DAYS_OLD,
      "opencode-2026-W49.db-shm": EIGHT_DAYS_OLD,
      // Written through its log, which leaves the database itself untouched.
      "opencode-2026-W50.db": EIGHT_DAYS_OLD,
      "opencode-2026-W50.db-wal": SIX_DAYS_OLD,
      "opencode-2026-W51.db": SIX_DAYS_OLD,
      "notes.txt": EIGHT_DAYS_OLD,
    });

    await start(freshHome(), fakeClock(NOW), { sessions });

    expect(under(sessions.opencode)).toEqual([
      "notes.txt",
      "opencode-2026-W50.db",
      "opencode-2026-W50.db-wal",
      "opencode-2026-W51.db",
    ]);
  });

  it("deletes what it can when one session file cannot be deleted", async () => {
    const sessions = sessionDirs();
    filesIn(sessions.claudeCode, {
      "conversation-1/old.jsonl": EIGHT_DAYS_OLD,
      "conversation-2/old.jsonl": EIGHT_DAYS_OLD,
    });
    filesIn(sessions.opencode, { "opencode-2026-W49.db": EIGHT_DAYS_OLD });
    const sealed = join(sessions.claudeCode, "conversation-1");
    chmodSync(sealed, 0o500);

    await start(freshHome(), fakeClock(NOW), { sessions });
    // So that the directory can be removed with the rest.
    chmodSync(sealed, 0o700);

    expect(under(sessions.claudeCode)).toEqual(["conversation-1", "conversation-1/old.jsonl"]);
    expect(under(sessions.opencode)).toEqual([]);
  });

  it("runs at a start and once each day after", async () => {
    const sessions = sessionDirs();
    const clock = fakeClock("2026-12-23T23:50:00+08:00");
    await start(freshHome(), clock, { sessions });
    filesIn(sessions.claudeCode, { "conversation-1/old.jsonl": EIGHT_DAYS_OLD });

    await clock.advanceTo("2026-12-23T23:59:00+08:00");
    expect(under(sessions.claudeCode)).toContain("conversation-1/old.jsonl");

    await clock.advanceTo("2026-12-24T00:01:00+08:00");
    expect(under(sessions.claudeCode)).toEqual([]);
  });

  it("leaves a conversation whose session it deleted to be replayed from its turns", async () => {
    const claude = stubbedClaude();
    onTestFinished(() => claude.close());
    const sessions = { claudeCode: claude.projects, opencode: emptyDir() };
    const clock = fakeClock("2026-12-23T23:59:00+08:00");
    const { door } = await start(
      freshHome({ harness: "claude-code", danielUserId: DANIEL }),
      clock,
      {
        harnessFactory: claudeCodeHarness(claude.paths),
        sessions,
      },
    );
    claude.script({ reply: "Noted." }, { reply: "Twine." });
    const thread = await say(door, "remember twine");
    const session = under(claude.projects).find((name) => name.endsWith(".jsonl")) ?? "";
    writtenAt(join(claude.projects, session), EIGHT_DAYS_OLD);

    await clock.advanceTo("2026-12-24T00:01:00+08:00");
    expect(under(claude.projects)).toEqual([]);
    await say(door, "what was it?", thread);

    expect(texts(door.replies(thread)).at(-1)).toBe("Twine.");
    // The start that found no session, and the one that was told everything.
    const [, resumed, replayed] = claude.starts();
    expect(resumed?.args).toContain("--resume");
    expect(replayed?.args).not.toContain("--resume");
    expect(replayed?.stdin).toContain("remember twine");
  });

  it("never takes a session from under a turn that is using it", async () => {
    const claude = stubbedClaude();
    onTestFinished(() => claude.close());
    const sessions = { claudeCode: claude.projects, opencode: emptyDir() };
    // A week and one minute before the turn that is to run across a midnight.
    const clock = fakeClock("2026-12-16T23:58:00+08:00");
    const { door } = await start(
      freshHome({ harness: "claude-code", danielUserId: DANIEL }),
      clock,
      {
        harnessFactory: claudeCodeHarness(claude.paths),
        sessions,
      },
    );
    claude.script({ reply: "Noted." }, { reply: "Twine.", held: true }, { reply: "Still twine." });
    const thread = await say(door, "remember twine");
    const session = under(claude.projects).find((name) => name.endsWith(".jsonl")) ?? "";
    writtenAt(join(claude.projects, session), "2026-12-16T23:58:00+08:00");
    // Jumped rather than passed, and then on to the day's prune, which still keeps the session.
    clock.set("2026-12-23T23:50:00+08:00");
    await clock.advanceTo("2026-12-23T23:59:00+08:00");
    expect(under(claude.projects)).not.toEqual([]);

    const answered = say(door, "what was it?", thread);
    await claude.held();
    await clock.advanceTo("2026-12-24T00:01:00+08:00");
    claude.release();
    await answered;
    await say(door, "and again?", thread);

    // Whatever the stub was last given, it or the session it resumed holds what was first said.
    const { args = [], stdin = "" } = claude.starts().at(-1) ?? {};
    const resumed = args.includes("--resume") ? args[args.indexOf("--resume") + 1] : "none";
    const kept = under(claude.projects)
      .filter((name) => name.endsWith(`${resumed}.jsonl`))
      .map((name) => readFileSync(join(claude.projects, name), "utf8"));
    expect([stdin, ...kept].join("\n")).toContain("remember twine");
  });
});
