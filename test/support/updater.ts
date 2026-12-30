// A made-up host for the supervisor: a bare repository of releases, an installed root in the
// temporary directory, and a host whose service and time the test holds.
import { type ChildProcess, spawn } from "node:child_process";
import { once } from "node:events";
import { copyFileSync, mkdirSync, readlinkSync, symlinkSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach } from "vitest";
import { type Paths, pathsOf } from "../../src/cli/paths.ts";
import { programs } from "../../src/host/programs.ts";
import type { Host } from "../../src/updater/port.ts";
import { supervise } from "../../src/updater/supervisor.ts";
import { gitSource, systemDisk } from "../../src/updater/system.ts";
import { freshUpdate, readUpdate, type Update, writeUpdate } from "../../src/updater/update.ts";
import { type FakeClock, fakeClock } from "./clock.ts";
import { emptyDir, git } from "./home.ts";

/** The release the made-up host runs before its update, and the one it is updated to. */
export const FROM = "v0.1.0";
export const TAG = "v0.3.0";

const GIB = 1024 ** 3;

export interface ReleaseRepo {
  url: string;
  /** The commit each tag is at. */
  commits: { "v0.2.0": string; "v0.3.0": string };
}

/** A bare repository holding two tagged releases, the later one under an annotated tag. */
export function releaseRepo(): ReleaseRepo {
  const work = emptyDir();
  git(work, "init", "--quiet", "--initial-branch=main");
  // What a release tells its own commit by, as the project has it.
  mkdirSync(join(work, "src/engine"), { recursive: true });
  for (const file of ["src/engine/release.ts", "src/engine/.gitattributes"]) {
    copyFileSync(new URL(`../../${file}`, import.meta.url), join(work, file));
  }
  const release = (version: string) => {
    writeFileSync(join(work, "package.json"), `${JSON.stringify({ name: "bumbo", version })}\n`);
    git(work, "add", "--all");
    git(work, "commit", "--quiet", "--message", `release ${version}`);
    return git(work, "rev-parse", "HEAD").trim();
  };
  const first = release("0.2.0");
  git(work, "tag", "v0.2.0");
  const second = release("0.3.0");
  git(work, "tag", "--annotate", "--message", "Bumbo 0.3.0", "v0.3.0");
  const bare = join(emptyDir(), "bumbo.git");
  git(work, "clone", "--quiet", "--bare", work, bare);
  return { url: `file://${bare}`, commits: { "v0.2.0": first, "v0.3.0": second } };
}

/** The update the made-up host is given, as it is before a supervisor has started on it. */
export function freshTo(repo: ReleaseRepo, tag: keyof ReleaseRepo["commits"] = TAG): Update {
  return freshUpdate({
    tag,
    commit: repo.commits[tag],
    from: FROM,
    skipModelCheck: false,
    updateId: "update-1",
    attemptId: "attempt-0",
    at: new Date("2026-01-01T00:00:00Z"),
  });
}

/** An update as one that began earlier left it: under way, to `tag`, unless `change` says other. */
export const earlier = (tag: string, change: Partial<Update> = {}): Update => ({
  ...freshUpdate({
    tag,
    commit: "b2".repeat(20),
    from: FROM,
    skipModelCheck: false,
    updateId: "update-1",
    attemptId: "attempt-0",
    at: new Date("2026-01-01T00:00:00Z"),
  }),
  step: "2",
  ...change,
});

/** An id as a beginning update makes up for itself. */
export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

/** Lets what is under way run until it waits for the clock or for nothing. */
export const settled = () => new Promise((resolve) => setImmediate(resolve));

/**
 * A root as the install leaves it, running `FROM`, whose `update.json` is `update`, or that has
 * none.
 */
export function installed(update?: Update): Paths {
  const paths = pathsOf(emptyDir());
  mkdirSync(join(paths.releases, FROM), { recursive: true });
  symlinkSync(join(paths.releases, FROM), paths.current);
  mkdirSync(paths.state, { mode: 0o700 });
  mkdirSync(join(paths.home, "store"), { recursive: true });
  const database = new DatabaseSync(databaseOf(paths));
  database.exec("PRAGMA journal_mode = WAL; CREATE TABLE cards (text TEXT)");
  database.exec("CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)");
  database.exec("INSERT INTO cards VALUES ('before the update')");
  database.close();
  if (update) writeUpdate(paths.state, update);
  return paths;
}

export const updateFile = (paths: Paths) => join(paths.state, "update.json");

export const databaseOf = (paths: Paths) => join(paths.home, "store/bumbo.db");

/** The update as the root's `update.json` has it. */
export function updateOf(paths: Paths): Update {
  const update = readUpdate(paths.state);
  if (!update) throw new Error("no update.json");
  return update;
}

/** The names of the releases the `current` and `previous` links name. */
export function links(paths: Paths): { current?: string; previous?: string } {
  const linked = (link: string) => {
    try {
      return basename(readlinkSync(link));
    } catch {
      return undefined;
    }
  };
  return { current: linked(paths.current), previous: linked(paths.previous) };
}

/** Writes the self-check of the engine's start, as the engine of the update's release does. */
export function writeSelfCheck(paths: Paths, change: Record<string, unknown> = {}): void {
  const { tag, attemptId, updateId } = updateOf(paths);
  const check = {
    tag,
    attemptId,
    updateId,
    at: "2026-01-01T00:00:00.000Z",
    door: true,
    model: true,
    probe: "pass",
    detail: "the model answered",
    ...change,
  };
  writeFileSync(join(paths.state, `selfcheck-${tag}.json`), JSON.stringify(check));
}

/** Thrown by the fake host where a test ends the supervisor, as a kill of its process would. */
export class Killed extends Error {}

/**
 * What a port's call does in place of its work: fail, or never return until it is stopped, or
 * ("die") do its work and have the supervisor killed before it hears of it.
 */
type Fault = Error | "hang" | "die";

export interface FakeHost {
  host: Host;
  clock: FakeClock;
  /** Whether the fake controller has the service running. */
  serviceActive: boolean;
  /**
   * The tags whose supervisor unit the fake controller has loaded: it runs, or waits to be started
   * again. Starting a unit loads it, and a test unloads it as systemd does one that has ended.
   */
  unitsLoaded: Set<string>;
  /** The supervisor units started, in order. */
  unitsStarted: { tag: string; from: string }[];
  /** The controller's calls, of `stop` and `kill`, that the service outlives: it runs on after them. */
  outlives: string[];
  /**
   * Every call of the service, and each clone, install, OpenCode fetch and copy, in order, with
   * `attempts` and the fake clock's time when it was made.
   */
  calls: { name: string; attempts: number; at: number }[];
  /** The calls a time limit stopped, with the fake clock's time then. */
  stopped: { name: string; at: number }[];
  /** What the next calls of the port of this name do in place of their work, the first first. */
  faults: Record<string, Fault[]>;
  /** What happens beside the port of this name, at each call of it and before its work. */
  when: Record<string, () => void>;
  /** What the next checkpoints report as `busy`, in place of the real result. */
  busy: number[];
  /** The bytes the disk reports free. */
  free: number;
  /** What the engine does when the service is started: by default it writes a passing self-check. */
  engine(): void;
  /** What happens beside each log line, before a kill at it. */
  heard?: (line: string) => void;
  /** Ends the supervisor at the first log line this says yes to. */
  killAt?: (line: string) => boolean;
  logs: string[];
  /** How many calls of a port are at work. */
  working: number;
  /** Whether a port's call has killed the supervisor, which `supervised` then ends as `Killed`. */
  dead: boolean;
}

/** A host that clones from `repo` for real, and fakes the service, the installs and the time. */
export function fakeHost(paths: Paths, repo: ReleaseRepo): FakeHost {
  const clock = fakeClock("2026-01-02T00:00:00Z");
  const source = gitSource(() => repo.url, paths.runtime, programs());
  const disk = systemDisk();
  const call = async <T>(
    name: string,
    signal: AbortSignal | undefined,
    work: () => T | Promise<T>,
  ): Promise<T> => {
    // A root with no update has had no tries either.
    const attempts = readUpdate(paths.state)?.attempts ?? 0;
    fake.calls.push({ name, attempts, at: clock.monotonic() });
    fake.when[name]?.();
    const fault = fake.faults[name]?.shift();
    if (fault === "hang") {
      return new Promise<never>((_, reject) => {
        signal?.addEventListener("abort", () => {
          fake.stopped.push({ name, at: clock.monotonic() });
          reject(new Error(`${name} was stopped`));
        });
      });
    }
    if (fault instanceof Error) throw fault;
    fake.working++;
    try {
      const done = await work();
      if (fault !== "die") return done;
    } finally {
      fake.working--;
    }
    fake.dead = true;
    return new Promise<never>(() => {});
  };
  /** A call that is made at once: it can fail, and nothing of it is recorded. */
  const atOnce = <T>(name: string, work: () => T): T => {
    fake.when[name]?.();
    const fault = fake.faults[name]?.shift();
    if (fault instanceof Error) throw fault;
    return work();
  };
  /** A stop or a kill: the service is active no more, unless it outlives this one. */
  const halt = (name: string, signal: AbortSignal) =>
    call(name, signal, () => {
      if (!fake.outlives.includes(name)) fake.serviceActive = false;
    });
  const fake: FakeHost = {
    clock,
    serviceActive: true,
    unitsLoaded: new Set(),
    unitsStarted: [],
    outlives: [],
    calls: [],
    stopped: [],
    faults: {},
    when: {},
    busy: [],
    free: 100 * GIB,
    engine: () => {
      // Only the new release writes a self-check that the supervisor may read.
      if (links(paths).current === updateOf(paths).tag) writeSelfCheck(paths);
    },
    logs: [],
    dead: false,
    working: 0,
    host: {
      clock,
      retryDelayMs: 30_000,
      log(line) {
        fake.logs.push(line);
        fake.heard?.(line);
        if (fake.killAt?.(line)) throw new Killed(line);
      },
      service: {
        active: (signal) => call("active", signal, () => fake.serviceActive),
        start: (signal) =>
          call("start", signal, () => {
            fake.serviceActive = true;
            fake.engine();
          }),
        stop: (signal) => halt("stop", signal),
        kill: (signal) => halt("kill", signal),
        restart: (signal) =>
          call("restart", signal, () => {
            fake.serviceActive = true;
            fake.engine();
          }),
        unitLoaded: (tag, signal) => call("unitLoaded", signal, () => fake.unitsLoaded.has(tag)),
        startUnit: (tag, from, signal) =>
          call("startUnit", signal, () => {
            // As `systemd-run` refuses a unit that exists.
            if (fake.unitsLoaded.has(tag)) {
              throw new Error(
                `systemd-run --user exited 1: Unit bumbo-update-${tag}.service exists`,
              );
            }
            fake.unitsLoaded.add(tag);
            fake.unitsStarted.push({ tag, from });
          }),
        ended: (signal) => call("ended", signal, () => {}),
      },
      source: {
        clone: (tag, into, signal) => call("clone", signal, () => source.clone(tag, into, signal)),
        head: (release) => source.head(release),
        install: (release, signal) =>
          call("install", signal, () => {
            mkdirSync(join(release, "node_modules"), { recursive: true });
          }),
        opencode: (release, signal) =>
          call("opencode", signal, () => {
            mkdirSync(join(release, "vendor/opencode"), { recursive: true });
          }),
      },
      disk: {
        free: () => fake.free,
        copy: (from, to, signal) => call("copy", signal, () => disk.copy(from, to, signal)),
        checkpoint: (file) => {
          const real = disk.checkpoint(file);
          return fake.busy.shift() ?? real;
        },
        mark: (file, marker, window) => atOnce("mark", () => disk.mark(file, marker, window)),
        marker: (file) => atOnce("marker", () => disk.marker(file)),
      },
    },
  };
  return fake;
}

/** The names of the calls recorded in `calls`, in order. */
export const made = (fake: FakeHost) => fake.calls.map((call) => call.name);

/**
 * Runs the supervisor to its end, the fake clock passing a second whenever no port is at work, so
 * that real work (a clone, a copy) takes no time by it.
 */
export async function supervised(fake: FakeHost, paths: Paths, tag: string = TAG): Promise<number> {
  let ended = false;
  const run = supervise(tag, paths, fake.host).finally(() => {
    ended = true;
  });
  run.catch(() => {});
  while (!ended && !fake.dead) {
    await new Promise((resolve) => setImmediate(resolve));
    if (!ended && !fake.dead && fake.working === 0) await fake.clock.advance(1000);
  }
  if (fake.dead) {
    fake.dead = false;
    throw new Killed();
  }
  return run;
}

const HOLDER = `
import { writeFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
const [lockFile, updateFile, update] = process.argv.slice(1);
const lock = new DatabaseSync(lockFile);
lock.exec("BEGIN EXCLUSIVE");
console.log("held");
// Held until it is killed, or for as long from now as its input then says.
process.stdin.once("data", (ms) => {
  setTimeout(() => {
    if (update) writeFileSync(updateFile, update);
    lock.exec("COMMIT");
    lock.close();
    process.exit();
  }, Number(ms));
  console.log("counting");
});
`;

export interface LockHolder {
  /**
   * Has the holder let the lock go `ms` from now, having first written its `thenWrites` as
   * `update.json`; resolves once it counts them. One who then waits for the lock at once, as a
   * waiter in this process must, its wait holding the process up, is waiting all the while.
   */
  letGoAfter(ms: number): Promise<void>;
  kill(): Promise<void>;
  /** Resolves once the holder is no more. */
  ended: Promise<unknown>;
}

/**
 * A second process that takes the update lock as the spec words it, and is returned once it holds
 * it, which it does until it is killed or told to let go.
 */
export async function lockHolder(
  paths: Paths,
  { thenWrites }: { thenWrites?: Update } = {},
): Promise<LockHolder> {
  const child = spawn(
    process.execPath,
    [
      "--input-type=module",
      "--eval",
      HOLDER,
      join(paths.state, "update-lock.db"),
      join(paths.state, "update.json"),
      thenWrites ? `${JSON.stringify(thenWrites, null, 2)}\n` : "",
    ],
    { stdio: ["pipe", "pipe", "inherit"] },
  );
  holders.push(child);
  const ended = once(child, "close");
  /** The holder's next word, which it has for each thing it has done. */
  const said = (what: string) =>
    Promise.race([
      once(child.stdout, "data"),
      ended.then(() => {
        throw new Error(`the lock's holder ended before it ${what}`);
      }),
    ]);
  await said("held the lock");
  return {
    ended,
    letGoAfter: async (ms) => {
      const counting = said("counted its hold");
      child.stdin.write(`${ms}\n`);
      await counting;
    },
    kill: async () => {
      child.kill("SIGKILL");
      await ended;
    },
  };
}

const holders: ChildProcess[] = [];

/** Whether the update lock is free right now: one who does not wait takes it, and lets it go. */
export function lockFree(paths: Paths): boolean {
  const lock = new DatabaseSync(join(paths.state, "update-lock.db"), { timeout: 0 });
  try {
    lock.exec("BEGIN EXCLUSIVE");
    return true;
  } catch (error) {
    // SQLite's busy, whose low byte is 5: another connection holds it.
    if (((error as { errcode?: number }).errcode ?? 0) % 256 !== 5) throw error;
    return false;
  } finally {
    lock.close();
  }
}

afterEach(() => {
  for (const holder of holders.splice(0)) holder.kill("SIGKILL");
});
