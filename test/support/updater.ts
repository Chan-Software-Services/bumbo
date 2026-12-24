// A made-up host for the supervisor: a bare repository of releases, an installed root in the
// temporary directory, and a host whose service and time the test holds.
import { mkdirSync, readlinkSync, symlinkSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { type Paths, pathsOf } from "../../src/cli/paths.ts";
import type { Host } from "../../src/updater/port.ts";
import { supervise } from "../../src/updater/supervisor.ts";
import { gitSource, programs, systemDisk } from "../../src/updater/system.ts";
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

/** A root as the install leaves it, running `FROM`, whose `update.json` is `update`. */
export function installed(update: Update): Paths {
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
  writeUpdate(paths.state, update);
  return paths;
}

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
  const { tag, attemptId } = updateOf(paths);
  const check = {
    tag,
    attemptId,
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
  /** The controller's calls, of `stop` and `kill`, that the service outlives: it runs on after them. */
  outlives: string[];
  /** Every call of a port, in order, with `attempts` and the fake clock's time when it was made. */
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
    fake.calls.push({ name, attempts: updateOf(paths).attempts, at: clock.monotonic() });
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
        mark: (file, marker) => atOnce("mark", () => disk.mark(file, marker)),
        marker: (file) => atOnce("marker", () => disk.marker(file)),
      },
    },
  };
  return fake;
}

/** The names of the calls made of the ports, in order. */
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
