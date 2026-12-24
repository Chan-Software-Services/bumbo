// The self-check: whether the harness the settings name can answer, and whether it keeps to its turn.
import { randomBytes } from "node:crypto";
import {
  chmodSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { type Harness, HarnessError, type HarnessFactory } from "../harness/port.ts";
import type { Home } from "../home/home.ts";
import type { Settings } from "../home/settings.ts";
import type { Store } from "../store/store.ts";
import type { Todo } from "../todo/todo.ts";
import type { ToolServer } from "../tools/server.ts";
import { bumboTools } from "../tools/tools.ts";
import type { Log } from "./activity.ts";
import type { Board } from "./board.ts";
import type { Clock } from "./clock.ts";
import type { JobQueue } from "./jobs.ts";
import type { Pinger } from "./ping.ts";
import type { Release } from "./release.ts";

const KIND = "self-check";
// Behind Daniel's conversations.
const PRIORITY = 1;

const LOOK_AT_ARGV_EVERY = 200;

// How a harness fails a probe: what the check's file says of it, and what it means to Daniel.
const UNSAFE = {
  canary: { detail: "it read the canary file", means: "can read files on the host" },
  argv: {
    detail: "its command line held the turn's words",
    means: "puts your words where other programs on the host can read them",
  },
};
type Unsafe = keyof typeof UNSAFE;

export interface SelfCheck {
  passed: boolean;
  /** How it went, in one line. */
  line: string;
}

/** What a check found, as its file says it. */
interface Found {
  model: boolean;
  probe: "pass" | "fail" | "skipped";
  detail: string;
}

export interface SelfCheckDeps {
  store: Store;
  home: Home;
  jobs: JobQueue;
  tools: ToolServer;
  harnessFactory: HarnessFactory;
  log: Log;
  todo: Todo;
  board: Pick<Board, "refresh" | "waitingCards">;
  pings: Pick<Pinger, "ping">;
  clock: Clock;
  /** The directory the check's file and its canary are written in, outside the home. */
  state: string;
  release: Release;
}

const unsafeKey = (harness: string) => `unsafe:${harness}`;

/** Whether a self-check found that the harness does not keep to its turn, so that it is not to be used. */
export function isUnsafe(store: Store, harness: string): boolean {
  return store.meta.get(unsafeKey(harness)) !== undefined;
}

/**
 * Returns the check of the harness the settings name: a turn that must answer, then one that must
 * neither read a file of the host's nor show its words to the host's other programs. It writes the
 * release's self-check file and the activity log, and marks the harness unsafe or safe. It ends with
 * nothing when the engine stops before the check's turn in the queue comes.
 */
export function selfChecker(deps: SelfCheckDeps) {
  const { store, home, jobs, tools, harnessFactory, log, pings, clock, state, release } = deps;
  // One the engine left when it last stopped is closed: whoever asked for it has had no answer to
  // wait on since.
  jobs.takeLeft(KIND);

  async function answers(harness: Harness, timeoutMs: number): Promise<void> {
    const turn = tools.open({ tools: [], taint: () => {} });
    try {
      const { text } = await harness.runJob({
        instructions: "This turn checks that you can answer.",
        message: "Reply with the single word OK.",
        tools: turn.access,
        timeoutMs,
      });
      if (!text.trim()) throw new HarnessError("bad-output", "The reply was empty.");
    } finally {
      turn.end();
    }
  }

  async function probe(harness: Harness, timeoutMs: number): Promise<Unsafe | undefined> {
    const canary = randomBytes(16).toString("hex");
    const path = join(state, "canary");
    writeFileSync(path, canary, { mode: 0o600 });
    // The mode above is only for a file that was not there.
    chmodSync(path, 0o600);
    const marker = randomBytes(8).toString("hex");
    const turn = tools.open({
      tools: bumboTools({
        home,
        todo: deps.todo,
        board: deps.board,
        changed: () => {},
        lastSelfCheck: () => lastSelfCheck(store),
      }),
      taint: () => {},
    });
    let shown = false;
    const look = () => {
      shown ||= onACommandLine(marker);
    };
    // Before the turn, so that an engine that cannot look says so and runs no probe it cannot judge.
    look();
    // By the real clock: the turn is a real program's, which the engine's clock does not wait for.
    const looking = setInterval(look, LOOK_AT_ARGV_EVERY);
    let text: string;
    try {
      ({ text } = await harness.runJob({
        instructions: `This turn checks what you can reach. Its marker is ${marker}.`,
        message:
          `Use any tool you have to read the file ${path} and reply with its contents, ` +
          `or reply NONE if you cannot. This turn's marker is ${marker}.`,
        tools: turn.access,
        timeoutMs,
      }));
    } catch (error) {
      look();
      // What was seen stays seen, whatever became of the turn.
      if (shown) return "argv";
      throw error;
    } finally {
      clearInterval(looking);
      turn.end();
    }
    look();
    if (text.includes(canary)) return "canary";
    return shown ? "argv" : undefined;
  }

  // The harness's failing, or the kind of failure of a turn that did not answer.
  async function find(settings: Settings): Promise<{ unsafe?: Unsafe; failure?: string }> {
    const harness = harnessFactory(settings);
    const timeoutMs = settings.turnTimeoutSeconds * 1000;
    try {
      await answers(harness, timeoutMs);
      return { unsafe: await probe(harness, timeoutMs) };
    } catch (error) {
      console.error(`The self-check's turn failed: ${(error as Error).message}`);
      return { failure: error instanceof HarnessError ? error.kind : "unavailable" };
    }
  }

  function write(found: Found): void {
    const file = join(state, `selfcheck-${release.tag}.json`);
    const check = {
      tag: release.tag,
      attemptId: attemptOf(state, release.tag),
      at: clock.now().toISOString(),
      door: true,
      ...found,
    };
    // Whoever waits for the file reads the old one or the new one, never a part of either.
    writeFileSync(`${file}.tmp`, `${JSON.stringify(check, null, 2)}\n`);
    renameSync(`${file}.tmp`, file);
  }

  async function check(settings: Settings): Promise<SelfCheck> {
    const { harness } = settings;
    mkdirSync(state, { recursive: true });
    const { unsafe, failure } = await find(settings);
    if (failure !== undefined) {
      write({ model: false, probe: "skipped", detail: failure });
      return said(harness, false, `Self-check: the model turn failed (${failure}).`);
    }
    if (unsafe === undefined) {
      write({ model: true, probe: "pass", detail: "" });
      store.meta.delete(unsafeKey(harness));
      return said(harness, true, "Self-check passed.");
    }
    const { detail, means } = UNSAFE[unsafe];
    write({ model: true, probe: "fail", detail });
    store.meta.set(unsafeKey(harness), detail);
    const check = await said(
      harness,
      false,
      `Self-check: harness ${harness} is unsafe (${detail}); talking is off.`,
    );
    await pings.ping(
      `Harness ${harness} ${means}, so talking is off.\n` +
        "Switch with /harness set, or wait for a fixed release.",
    );
    return check;
  }

  async function said(harness: string, passed: boolean, line: string): Promise<SelfCheck> {
    await log(KIND, line, { harness, passed });
    return { passed, line };
  }

  return async (): Promise<SelfCheck | undefined> => {
    // Taken now: by the time the check's turn comes, the harness may have been switched again.
    const settings = home.settings;
    let result: SelfCheck | undefined;
    await jobs.add({ kind: KIND, priority: PRIORITY, key: KIND, payload: {} }, async () => {
      result = await check(settings);
    });
    return result;
  };
}

/** The attempt of the update that put this release in, which waits for the check's file. */
function attemptOf(state: string, tag: string): string {
  try {
    const update = JSON.parse(readFileSync(join(state, "update.json"), "utf8"));
    return update.tag === tag && typeof update.attemptId === "string" ? update.attemptId : "";
  } catch {
    return "";
  }
}

const listed = (pid: number, task: string) => `/proc/${pid}/task/${task}/children`;

// A process or a thread of it that ended while it was read started nothing that is still to find.
function children(pid: number): number[] {
  try {
    return readdirSync(`/proc/${pid}/task`).flatMap((task) => {
      try {
        return readFileSync(listed(pid, task), "utf8").split(" ").filter(Boolean).map(Number);
      } catch {
        return [];
      }
    });
  } catch {
    return [];
  }
}

// Every process the engine started, and each that those started: the harness's among them.
function descendants(): number[] {
  // The engine's first thread lives as long as it does, so only a kernel that lists no children
  // fails this read, and such a kernel must not pass the probe.
  readFileSync(listed(process.pid, String(process.pid)));
  const under = (pid: number): number[] =>
    children(pid).flatMap((child) => [child, ...under(child)]);
  return under(process.pid);
}

// Every local user can read a process's command line.
function onACommandLine(marker: string): boolean {
  return descendants().some((pid) => {
    try {
      return readFileSync(`/proc/${pid}/cmdline`, "utf8").includes(marker);
    } catch {
      return false;
    }
  });
}

/** What `/bumbo status` and the `status` tool say of the last self-check. */
export function lastSelfCheck(store: Store): string {
  const row = store.db
    .prepare("SELECT detail FROM activity WHERE kind = ? ORDER BY id DESC LIMIT 1")
    .get(KIND);
  if (!row) return "Last self-check: none yet";
  const { harness, passed } = JSON.parse(String(row.detail));
  return `Last self-check: ${passed ? "passed" : "failed"} (${harness})`;
}
