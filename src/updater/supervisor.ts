// The supervisor: installs the release `update.json` names, one sub-step at a time, and decides
// each from the disk, so that every start of it is a resume.
import { randomUUID } from "node:crypto";
import {
  existsSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
} from "node:fs";
import { basename, join } from "node:path";
import type { Paths } from "../cli/paths.ts";
import type { Host, ServiceController } from "./port.ts";
import { rollBack } from "./rollback.ts";
import {
  readUpdate,
  type SelfCheckFile,
  type Step,
  selfCheckFile,
  type Update,
  writeUpdate,
} from "./update.ts";

const MINUTE = 60_000;
const GIB = 1024 ** 3;
/** How many times a step is tried. */
const TRIES = 3;
const RETRY_DELAY_MS = 30_000;
/** How long step 4 waits for the new release's self-check, and how often it looks. */
const CHECK_WAIT_MS = 5 * MINUTE;
const CHECK_EVERY_MS = 1000;
/** The start from which the supervisor tries nothing more: it has kept stopping. */
const LATE_START = 6;
const KEPT_STOPPING = "the supervisor kept stopping";
/** How many copies of the database a made update leaves: its own and the one before. */
const COPIES_KEPT = 2;

/** One start of the supervisor on an update. */
export interface Start {
  paths: Paths;
  host: Host;
  /** The update as `update.json` has it. */
  update: Update;
  /** Whether this start is a late one: the step the update names has failed, with no try of it. */
  late: boolean;
  /** Makes these changes to `update.json`, in one write. */
  write(change: Partial<Update>): void;
  /** Runs `work`, which is `what`, for no longer than `ms`: past it, it is stopped and has failed. */
  limited<T>(ms: number, what: string, work: (signal: AbortSignal) => Promise<T>): Promise<T>;
}

function startOf(paths: Paths, host: Host, update: Update): Start {
  const start: Start = {
    paths,
    host,
    update,
    late: false,
    write(change) {
      start.update = { ...start.update, ...change, at: host.clock.now().toISOString() };
      writeUpdate(paths.state, start.update);
    },
    async limited(ms, what, work) {
      const limit = new AbortController();
      const cancel = host.clock.after(ms, async () => limit.abort());
      try {
        // The work ends once it is stopped, so nothing of it runs on beside the next try.
        return await work(limit.signal);
      } catch (error) {
        if (!limit.signal.aborted) throw error;
        throw new Error(`${what} took longer than ${ms / MINUTE} minutes`);
      } finally {
        cancel();
      }
    },
  };
  return start;
}

/** A failure that no further try of its step would mend. */
class Final extends Error {}

const said = (error: unknown) => (error instanceof Error ? error.message : String(error));

function sleep(start: Start, ms: number): Promise<void> {
  return new Promise((resolve) => {
    start.host.clock.after(ms, async () => resolve());
  });
}

const releaseOf = (start: Start, name: string) => join(start.paths.releases, name);

/** The release a link names, or undefined when there is no such link. */
function linked(link: string): string | undefined {
  try {
    return basename(readlinkSync(link));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

/** Points the link at the release, in one rename. */
function point(link: string, release: string): void {
  const next = `${link}.new`;
  rmSync(next, { force: true });
  symlinkSync(release, next);
  renameSync(next, link);
}

/** Step 1: the release's directory holds the tag, at the commit the update names. */
async function clone(start: Start): Promise<void> {
  const { source } = start.host;
  const { tag, commit } = start.update;
  const release = releaseOf(start, tag);
  const partial = `${release}.partial`;
  if (existsSync(release)) {
    if (source.head(release) === commit) return;
    // A release that runs, or that the rollback puts back, is never removed.
    for (const link of ["current", "previous"] as const) {
      if (linked(start.paths[link]) !== tag) continue;
      throw new Final(`releases/${tag} is the ${link} release at another commit`);
    }
    rmSync(release, { recursive: true });
  }
  rmSync(partial, { recursive: true, force: true });
  await start.limited(10 * MINUTE, "the clone", (signal) => source.clone(tag, partial, signal));
  const head = source.head(partial);
  if (head !== commit) throw new Error(`${tag} is at ${head ?? "no commit"}, not at ${commit}`);
  renameSync(partial, release);
}

function size(file: string): number {
  return statSync(file, { throwIfNoEntry: false })?.size ?? 0;
}

/** Step 2: there is room for the copies of the database, and the release has what it runs on. */
async function prepare(start: Start): Promise<void> {
  const { source, disk } = start.host;
  const database = join(start.paths.home, "store/bumbo.db");
  const needed = 2 * (size(database) + size(`${database}-wal`)) + GIB;
  const free = disk.free(start.paths.root);
  if (free < needed) {
    throw new Error(`the disk has ${free} bytes free, and the update needs ${needed}`);
  }
  const release = releaseOf(start, start.update.tag);
  await start.limited(15 * MINUTE, "npm ci", (signal) => source.install(release, signal));
  await start.limited(10 * MINUTE, "the OpenCode fetch", (signal) =>
    source.opencode(release, signal),
  );
}

/** Asks systemd one thing of the service, `what`, and gives it two minutes to answer. */
function ask<T>(
  start: Start,
  what: string,
  of: (service: ServiceController, signal: AbortSignal) => Promise<T>,
): Promise<T> {
  return start.limited(2 * MINUTE, what, (signal) => of(start.host.service, signal));
}

/** `3-stop`: nothing writes to the database any more. */
const stop = (start: Start) => ask(start, "the stop", (service, signal) => service.stop(signal));

const isActive = (start: Start) =>
  ask(start, "the look at the service", (service, signal) => service.active(signal));

/** Starts the service when it is not active. Best effort: its own restarts mend what this cannot. */
async function startService(start: Start): Promise<void> {
  try {
    if (await isActive(start)) return;
    await ask(start, "the start", (service, signal) => service.start(signal));
  } catch (error) {
    start.host.log(`bumbo.service was not started: ${said(error)}`);
  }
}

/** `3-copy`: the database as it is before the new release opens it, whole in its one file. */
async function copy(start: Start): Promise<void> {
  const { disk } = start.host;
  const before = join(start.paths.state, `bumbo-before-${start.update.tag}.db`);
  const partial = `${before}.partial`;
  // A service that a restart of the host brought back would write under the copy.
  if (await isActive(start)) await stop(start);
  // What an earlier try left is no part of this one's copy.
  for (const suffix of ["", "-wal", "-shm"]) rmSync(partial + suffix, { force: true });
  await start.limited(15 * MINUTE, "the copy", (signal) =>
    disk.copy(join(start.paths.home, "store/bumbo.db"), partial, signal),
  );
  const busy = disk.checkpoint(partial);
  if (busy !== 0) throw new Error(`the copy's checkpoint was busy (${busy})`);
  for (const suffix of ["-wal", "-shm"]) rmSync(partial + suffix, { force: true });
  renameSync(partial, before);
}

/** `3-switch`: `previous` names the old release, then `current` the new one. */
async function switchOver(start: Start): Promise<void> {
  const { tag, from } = start.update;
  if (linked(start.paths.current) === tag) return;
  point(start.paths.previous, releaseOf(start, from));
  point(start.paths.current, releaseOf(start, tag));
}

const checkFile = (start: Start) => selfCheckFile(start.paths.state, start.update.tag);

/** `3-start`: the new release starts, and only the self-check of this start will count. */
async function startRelease(start: Start): Promise<void> {
  rmSync(checkFile(start), { force: true });
  start.write({ attemptId: randomUUID() });
  await ask(start, "the start", (service, signal) => service.restart(signal));
}

/** The steps that are tried again when they fail, in order. */
const TRIED: [Step, (start: Start) => Promise<void>][] = [
  ["1", clone],
  ["2", prepare],
  ["3-stop", stop],
  ["3-copy", copy],
  ["3-switch", switchOver],
  ["3-start", startRelease],
];

/** The steps whose failure leaves the service running and the database as it was. */
const UNTOUCHED: Step[] = ["1", "2", "3-stop"];

/** Makes the step until it passes, and returns why it failed when its last try does. */
async function tried(start: Start, step: Step, work: (start: Start) => Promise<void>) {
  for (;;) {
    start.host.log(`step ${step}, try ${start.update.attempts + 1}`);
    try {
      await work(start);
      return undefined;
    } catch (error) {
      const attempts = start.update.attempts + 1;
      if (attempts >= TRIES || error instanceof Final) return said(error);
      start.write({ attempts });
      start.host.log(`step ${step} failed, and is tried again: ${said(error)}`);
      await sleep(start, start.host.retryDelayMs ?? RETRY_DELAY_MS);
    }
  }
}

/** The self-check of the start `3-start` made, when the engine has written it. */
function readCheck(start: Start): SelfCheckFile | undefined {
  let check: SelfCheckFile;
  try {
    check = JSON.parse(readFileSync(checkFile(start), "utf8"));
  } catch {
    // Not written yet.
    return undefined;
  }
  return check.attemptId === start.update.attemptId ? check : undefined;
}

/** Whether the self-check says the release runs: without its model too, when the update skips that. */
const passes = (check: SelfCheckFile, skipModelCheck: boolean) =>
  check.door === true && (check.model === true || skipModelCheck) && check.probe !== "fail";

/** Step 4: waits for the new release to say that it runs. */
async function awaitCheck(start: Start): Promise<SelfCheckFile | undefined> {
  const { clock } = start.host;
  const started = clock.monotonic();
  // A supervisor that was killed here may find the service down, with nothing to write the check.
  await startService(start);
  for (;;) {
    const check = readCheck(start);
    if (check) return check;
    if (clock.monotonic() - started >= CHECK_WAIT_MS) return undefined;
    await sleep(start, CHECK_EVERY_MS);
  }
}

/** Deletes what no rollback needs any more. Best effort: the update is made whatever this does. */
function prune(start: Start): void {
  const { state } = start.paths;
  const remove = (path: string) => {
    try {
      rmSync(path, { recursive: true, force: true });
    } catch (error) {
      start.host.log(`${path} was not deleted: ${said(error)}`);
    }
  };
  try {
    const kept = [linked(start.paths.current), linked(start.paths.previous)];
    for (const name of readdirSync(start.paths.releases)) {
      if (!kept.includes(name)) remove(join(start.paths.releases, name));
    }
  } catch (error) {
    start.host.log(`the old releases were not deleted: ${said(error)}`);
  }
  try {
    const copies = readdirSync(state)
      .filter((name) => /^bumbo-before-.*\.db$/.test(name))
      .map((name) => ({ path: join(state, name), made: statSync(join(state, name)).mtimeMs }))
      .sort((a, b) => b.made - a.made);
    for (const copy of copies.slice(COPIES_KEPT)) remove(copy.path);
  } catch (error) {
    start.host.log(`the old copies of the database were not deleted: ${said(error)}`);
  }
}

/** `5-end`: the update has failed, and Bumbo runs again. */
async function end(start: Start): Promise<number> {
  start.write({ state: "failed" });
  start.host.log(`the update to ${start.update.tag} failed: ${start.update.reason}`);
  await startService(start);
  return 0;
}

/** The reason of an update that ends at a late start: it says so once, whatever it said before. */
function keptStopping(step: Step, reason: string | null): string {
  if (reason === null) return `step ${step}: ${KEPT_STOPPING}`;
  return reason.includes(KEPT_STOPPING) ? reason : `${reason}; ${KEPT_STOPPING}`;
}

/** Ends an update whose step failed its last try. */
async function fail(
  start: Start,
  step: Step,
  reason: string,
  check?: SelfCheckFile,
): Promise<number> {
  if (UNTOUCHED.includes(step)) {
    start.write({ step: "5-end", reason, db: "untouched", attempts: 0 });
  } else {
    await rollBack(start, { step, reason, check });
  }
  return end(start);
}

/**
 * Makes the update to `tag` that `update.json` records, from the step it names, and returns the
 * exit status: 0 once the update has an outcome.
 */
export async function supervise(tag: string, paths: Paths, host: Host): Promise<number> {
  const found = readUpdate(paths.state);
  if (!found) {
    host.log(`${paths.state} records no update`);
    return 0;
  }
  if (found.tag !== tag) {
    host.log(`the update is to ${found.tag}, not to ${tag}: nothing is done`);
    return 0;
  }
  const start = startOf(paths, host, found);
  if (found.state !== "running") {
    // The outcome is written, and final: all that may be left to do is to bring Bumbo back.
    await startService(start);
    return 0;
  }
  start.write({ runs: found.runs + 1 });
  start.late = start.update.runs >= LATE_START;
  const named = start.update.step;
  if (named === "5-end") return end(start);
  if (named.startsWith("5-")) {
    await rollBack(start);
    return end(start);
  }
  if (start.late) return fail(start, named, keptStopping(named, start.update.reason));
  const from = TRIED.findIndex(([step]) => step === start.update.step);
  for (const [step, work] of from < 0 ? [] : TRIED.slice(from)) {
    if (start.update.step !== step) {
      const previousBefore = start.update.previousBefore ?? linked(paths.previous) ?? "none";
      start.write({ step, attempts: 0, ...(step === "3-switch" ? { previousBefore } : {}) });
    }
    const why = await tried(start, step, work);
    if (why !== undefined) return fail(start, step, `step ${step}: ${why}`);
    host.log(`step ${step} is made`);
  }
  if (start.update.step !== "4") start.write({ step: "4", attempts: 0 });
  host.log("step 4, waiting for the self-check");
  const check = await awaitCheck(start);
  if (!check || !passes(check, start.update.skipModelCheck)) {
    const why = check ? `the self-check failed: ${check.detail}` : "no self-check was written";
    return fail(start, "4", `step 4: ${why}`, check);
  }
  host.log(`the self-check passed: ${check.detail}`);
  start.write({ state: "checked" });
  host.log(`the update to ${tag} is made`);
  prune(start);
  return 0;
}
