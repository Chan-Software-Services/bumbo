import { chmodSync, existsSync, mkdirSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import { fakeDoor } from "../../src/door/fake.ts";
import { systemClock } from "../../src/engine/clock.ts";
import { claudeCodeHarness } from "../../src/harness/claude-code/claude-code.ts";
import { fakeHarness } from "../../src/harness/fake.ts";
import { opencodeHarness } from "../../src/harness/opencode/opencode.ts";
import { SETTINGS_PATH, type Settings } from "../../src/home/settings.ts";
import { linuxHost } from "../../src/host/linux/linux.ts";
import { activity, addAt, say, start, texts } from "../support/bumbo.ts";
import { fakeClock } from "../support/clock.ts";
import { command, home, receipt, said } from "../support/daniel.ts";
import { emptyDir, freshHome, read, write } from "../support/home.ts";

const EIGHT = "2026-12-18T08:00:00+08:00";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("a start", () => {
  it("is refused while another Bumbo runs on the home", async () => {
    const home = freshHome();
    await start(home, fakeClock(EIGHT));

    await expect(start(home, fakeClock(EIGHT))).rejects.toThrow(
      "Another Bumbo is running on this home.",
    );
  });

  it("makes no database where there is no home", async () => {
    const dir = emptyDir();

    await expect(start(dir, fakeClock(EIGHT))).rejects.toThrow("is not a Bumbo home");

    expect(existsSync(join(dir, "store"))).toBe(false);
  });

  it("finishes answering what is under way before it lets go of the home", async () => {
    const dir = home();
    const { bumbo, door } = await start(dir, fakeClock(EIGHT));

    const added = command(door, "todo", "add", { text: "Milk" });
    await bumbo.close();

    expect(said(await added)).toEqual(receipt("Added 1. Milk"));
    expect(texts(door.posts("brief"))[0]).toContain("1. Milk");
  });

  it("lets go of the home when the door does not close", async () => {
    const home = freshHome();
    const { bumbo, door } = await start(home, fakeClock(EIGHT));
    door.failNext(1);

    await expect(bumbo.close()).rejects.toThrow("close");

    await start(home, fakeClock(EIGHT));
  });

  it("lets go of the home when the door does not connect", async () => {
    const home = freshHome();
    const door = fakeDoor();
    door.failNext(1);

    await expect(start(home, fakeClock(EIGHT), { door })).rejects.toThrow("connect");

    await start(home, fakeClock(EIGHT), { door });
  });

  // Neither is run: the self-check's turns are answered for them.
  it.each([
    [
      "Claude Code",
      (turns: string) => claudeCodeHarness({ binary: "no-claude", turns, secrets: [] }),
    ],
    [
      "OpenCode",
      (turns: string) =>
        opencodeHarness({
          binary: "no-opencode",
          claude: "no-claude",
          turns,
          databases: turns,
          secrets: [],
        }),
    ],
  ])("leaves no turn directory that an earlier start of %s left", async (_, harnessOn) => {
    const turns = emptyDir();
    for (const left of ["turn-a1B2c3", "conversation-1"]) {
      mkdirSync(join(turns, left));
      write(turns, join(left, "instructions.md"), "Made-up instructions.\n");
    }

    await start(freshHome(), fakeClock(EIGHT), { harnessFactory: harnessOn(turns) });

    expect(readdirSync(turns)).toEqual([]);
  });

  it("is when a hand edit of the model is taken up, and not before", async () => {
    const homeDir = home();
    const harness = fakeHarness();
    const asked: string[] = [];
    const harnessFactory = ({ model }: Settings) => {
      asked.push(model.opencode);
      return harness;
    };
    const { bumbo, door } = await start(homeDir, fakeClock(EIGHT), { harnessFactory });
    const settings = JSON.parse(read(homeDir, SETTINGS_PATH));
    settings.model.opencode = "made-up/model";
    write(homeDir, SETTINGS_PATH, JSON.stringify(settings));

    await say(door, "one");
    expect(asked.at(-1)).toBe("claude-agent/sonnet");
    await bumbo.close();

    const again = await start(homeDir, fakeClock(EIGHT), { harnessFactory });
    await say(again.door, "two");
    expect(asked.at(-1)).toBe("made-up/model");
  });

  it("closes the door it connected when it fails after that", async () => {
    const home = freshHome();
    const { bumbo } = await start(home, fakeClock(EIGHT));
    await bumbo.close();
    const db = new DatabaseSync(join(home, "store", "bumbo.db"));
    db.exec(`CREATE TRIGGER no_start BEFORE INSERT ON activity WHEN NEW.kind = 'start'
      BEGIN SELECT RAISE(ABORT, 'No start line'); END`);
    db.close();
    const door = fakeDoor();

    await expect(start(home, fakeClock(EIGHT), { door })).rejects.toThrow("No start line");

    expect(door.calls.map(({ name }) => name)).toContain("close");
  });
});

/** A `timedatectl` that says what the test last told it to, first on the PATH. */
function stubTimedatectl() {
  const dir = emptyDir();
  const answer = (word: string) => write(dir, "answer", `${word}\n`);
  answer("no");
  const script = [
    "#!/bin/sh",
    '[ "$*" = "show -p NTPSynchronized --value" ] || exit 1',
    'exec cat "$(dirname "$0")/answer"',
  ];
  write(dir, "timedatectl", `${script.join("\n")}\n`);
  chmodSync(join(dir, "timedatectl"), 0o755);
  vi.stubEnv("PATH", `${dir}:${process.env.PATH}`);
  return answer;
}

const UNCONFIRMED = "The clock was not confirmed synchronized at start.";

describe("the wait for the clock", () => {
  it("holds the sweep until timedatectl says yes", async () => {
    const answer = stubTimedatectl();
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const clock = fakeClock(EIGHT, linuxHost().clockConfirmed);
    const { door } = await start(freshHome(), clock);

    await clock.advance(150_000);
    expect(door.posts("brief")).toEqual([]);
    // Once a minute, at 0, 60 and 120 seconds.
    expect(log).toHaveBeenCalledTimes(3);

    answer("yes");
    await clock.advance(5_000);

    expect(door.posts("brief")).toHaveLength(1);
    expect(texts(door.posts("activity"))).not.toContain(UNCONFIRMED);
  });

  it("holds only the sweep: the self-check is written and said at once", async () => {
    const answer = stubTimedatectl();
    vi.spyOn(console, "log").mockImplementation(() => {});
    const dir = freshHome();
    const clock = fakeClock(EIGHT, linuxHost().clockConfirmed);
    const { door } = await start(dir, clock);

    expect(existsSync(join(`${dir}-state`, "selfcheck-dev.json"))).toBe(true);
    expect(texts(door.posts("activity"))).toContain("Self-check passed.");
    expect(door.posts("brief")).toEqual([]);

    answer("yes");
    await clock.advance(5_000);
    expect(door.posts("brief")).toHaveLength(1);
  });

  it("sweeps after 10 minutes of no and says the clock is unconfirmed", async () => {
    stubTimedatectl();
    vi.spyOn(console, "log").mockImplementation(() => {});
    const home = freshHome();
    const clock = fakeClock(EIGHT, linuxHost().clockConfirmed);
    const { bumbo, door } = await start(home, clock);

    await clock.advance(595_000);
    expect(door.posts("brief")).toEqual([]);
    await clock.advance(5_000);

    expect(door.posts("brief")).toHaveLength(1);
    expect(texts(door.posts("activity"))).toContain(UNCONFIRMED);
    await bumbo.close();
    expect(activity(home).map((row) => row.kind)).toContain("clock-unconfirmed");
  });

  it("lets no change end the day by a clock not yet confirmed", async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    const dir = home();
    addAt(dir, "2026-12-18T12:00:00+08:00", ["Oil the gate"]);
    let confirmed = false;
    const clock = fakeClock("2026-12-19T01:00:00+08:00", async () => confirmed);
    const { door } = await start(dir, clock);

    const added = await command(door, "todo", "add", { text: "Press the leaves" });
    clock.set("2026-12-18T17:00:00+08:00");
    confirmed = true;
    await clock.advance(60_000);

    expect(said(added)).toEqual(receipt("Added 2. Press the leaves"));
    expect(existsSync(join(dir, "todo", "2026-12-19.md"))).toBe(false);
    expect(texts(door.posts("brief"))).toEqual([expect.stringContaining("**Fri 18 Dec**")]);
  });

  it("takes a timedatectl that cannot run for a no", async () => {
    vi.stubEnv("PATH", emptyDir());

    expect(await linuxHost().clockConfirmed()).toBe(false);
  });
});

describe("the system clock", () => {
  it("runs a timer once unless it is cancelled", async () => {
    vi.useFakeTimers();
    const clock = systemClock();
    const kept = vi.fn(async () => {});
    const cancelled = vi.fn(async () => {});

    clock.after(60_000, kept);
    clock.after(60_000, cancelled)();
    await vi.advanceTimersByTimeAsync(180_000);
    vi.useRealTimers();

    expect(kept).toHaveBeenCalledOnce();
    expect(cancelled).not.toHaveBeenCalled();
  });
});
