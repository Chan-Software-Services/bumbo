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
import type { Host } from "./ports.ts";
import { rollBack } from "./rollback.ts";
import { readUpdate, type Step, type Update, writeUpdate } from "./update.ts";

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
export interface Run {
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

/** What the new release's engine wrote of its own start. */
export interface Check {
  attemptId: string;
  door: boolean;
  model: boolean;
  probe: "pass" | "fail" | "skipped";
  detail: string;
}

function runOf(paths: Paths, host: Host, update: Update): Run {
  const run: Run = {
    paths,
    host,
    update,
    late: false,
    write(change) {
      run.update = { ...run.update, ...change, at: host.clock.now().toISOString() };
      writeUpdate(paths.state, run.update);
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
  return run;
}

/** A failure that no further try of its step would mend. */
class Final extends Error {}

const said = (error: unknown) => (error instanceof Error ? error.message : String(error));

function sleep(run: Run, ms: number): Promise<void> {
  return new Promise((resolve) => {
    run.host.clock.after(ms, async () => resolve());
  });
}

const releaseOf = (run: Run, name: string) => join(run.paths.releases, name);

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
async function clone(run: Run): Promise<void> {
  const { source } = run.host;
  const { tag, commit } = run.update;
  const release = releaseOf(run, tag);
  const partial = `${release}.partial`;
  if (existsSync(release)) {
    if (source.head(release) === commit) return;
    // A release that runs, or that the way back leads to, is never removed.
    for (const link of ["current", "previous"] as const) {
      if (linked(run.paths[link]) !== tag) continue;
      throw new Final(`releases/${tag} is the ${link} release at another commit`);
    }
    rmSync(release, { recursive: true });
  }
  rmSync(partial, { recursive: true, force: true });
  await run.limited(10 * MINUTE, "the clone", (signal) => source.clone(tag, partial, signal));
  const head = source.head(partial);
  if (head !== commit) throw new Error(`${tag} is at ${head ?? "no commit"}, not at ${commit}`);
  renameSync(partial, release);
}

function size(file: string): number {
  return statSync(file, { throwIfNoEntry: false })?.size ?? 0;
}

/** Step 2: there is room for the copies of the database, and the release has what it runs on. */
async function prepare(run: Run): Promise<void> {
  const { source, disk } = run.host;
  const database = join(run.paths.home, "store/bumbo.db");
  const needed = 2 * (size(database) + size(`${database}-wal`)) + GIB;
  const free = disk.free(run.paths.root);
  if (free < needed) {
    throw new Error(`the disk has ${free} bytes free, and the update needs ${needed}`);
  }
  const release = releaseOf(run, run.update.tag);
  await run.limited(15 * MINUTE, "npm ci", (signal) => source.install(release, signal));
  await run.limited(10 * MINUTE, "the OpenCode fetch", (signal) =>
    source.opencode(release, signal),
  );
}

/** `3-stop`: nothing writes to the database any more. */
async function stop(run: Run): Promise<void> {
  const { service } = run.host;
  await run.limited(2 * MINUTE, "the stop", (signal) => service.stop(signal));
}

const isActive = (run: Run) =>
  run.limited(2 * MINUTE, "the look at the service", (signal) => run.host.service.active(signal));

/** Starts the service when it does not run. Best effort: its own restarts mend what this cannot. */
async function startService(run: Run): Promise<void> {
  const { service } = run.host;
  try {
    if (await isActive(run)) return;
    await run.limited(2 * MINUTE, "the start", (signal) => service.start(signal));
  } catch (error) {
    run.host.log(`bumbo.service was not started: ${said(error)}`);
  }
}

/** `3-copy`: the database as it is before the new release opens it, whole in its one file. */
async function copy(run: Run): Promise<void> {
  const { disk } = run.host;
  const before = join(run.paths.state, `bumbo-before-${run.update.tag}.db`);
  const partial = `${before}.partial`;
  // A service that a restart of the host brought back would write under the copy.
  if (await isActive(run)) await stop(run);
  // What an earlier try left is no part of this one's copy.
  for (const suffix of ["", "-wal", "-shm"]) rmSync(partial + suffix, { force: true });
  await run.limited(15 * MINUTE, "the copy", (signal) =>
    disk.copy(join(run.paths.home, "store/bumbo.db"), partial, signal),
  );
  const busy = disk.checkpoint(partial);
  if (busy !== 0) throw new Error(`the copy's checkpoint was busy (${busy})`);
  for (const suffix of ["-wal", "-shm"]) rmSync(partial + suffix, { force: true });
  renameSync(partial, before);
}

/** `3-switch`: `previous` names the old release, then `current` the new one. */
async function switchOver(run: Run): Promise<void> {
  const { tag, from } = run.update;
  if (linked(run.paths.current) === tag) return;
  point(run.paths.previous, releaseOf(run, from));
  point(run.paths.current, releaseOf(run, tag));
}

const checkFile = (run: Run) => join(run.paths.state, `selfcheck-${run.update.tag}.json`);

/** `3-start`: the new release starts, and only the self-check of this start will count. */
async function start(run: Run): Promise<void> {
  const { service } = run.host;
  rmSync(checkFile(run), { force: true });
  run.write({ attemptId: randomUUID() });
  await run.limited(2 * MINUTE, "the start", (signal) => service.restart(signal));
}

/** The steps that are tried again when they fail, in order. */
const TRIED: [Step, (run: Run) => Promise<void>][] = [
  ["1", clone],
  ["2", prepare],
  ["3-stop", stop],
  ["3-copy", copy],
  ["3-switch", switchOver],
  ["3-start", start],
];

/** The steps whose failure leaves the service running and the database as it was. */
const UNTOUCHED: Step[] = ["1", "2", "3-stop"];

/** Makes the step until it passes, and returns why it failed when its last try does. */
async function tried(run: Run, step: Step, work: (run: Run) => Promise<void>) {
  for (;;) {
    run.host.log(`step ${step}, try ${run.update.attempts + 1}`);
    try {
      await work(run);
      return undefined;
    } catch (error) {
      const attempts = run.update.attempts + 1;
      if (attempts >= TRIES || error instanceof Final) return said(error);
      run.write({ attempts });
      run.host.log(`step ${step} failed, and is tried again: ${said(error)}`);
      await sleep(run, run.host.retryDelayMs ?? RETRY_DELAY_MS);
    }
  }
}

/** The self-check of the start `3-start` made, when the engine has written it. */
function readCheck(run: Run): Check | undefined {
  let check: Check;
  try {
    check = JSON.parse(readFileSync(checkFile(run), "utf8"));
  } catch {
    // Not written yet.
    return undefined;
  }
  return check.attemptId === run.update.attemptId ? check : undefined;
}

/** Whether the self-check says the release runs: without its model too, when the update skips that. */
const passes = (check: Check, skipModelCheck: boolean) =>
  check.door === true && (check.model === true || skipModelCheck) && check.probe !== "fail";

/** Step 4: waits for the new release to say that it runs. */
async function awaitCheck(run: Run): Promise<Check | undefined> {
  const { clock } = run.host;
  const started = clock.monotonic();
  // A supervisor that was killed here may find the service down, with nothing to write the check.
  await startService(run);
  for (;;) {
    const check = readCheck(run);
    if (check) return check;
    if (clock.monotonic() - started >= CHECK_WAIT_MS) return undefined;
    await sleep(run, CHECK_EVERY_MS);
  }
}

/** Deletes what no way back needs any more. Best effort: the update is made whatever this does. */
function prune(run: Run): void {
  const { state } = run.paths;
  const remove = (path: string) => {
    try {
      rmSync(path, { recursive: true, force: true });
    } catch (error) {
      run.host.log(`${path} was not deleted: ${said(error)}`);
    }
  };
  try {
    const kept = [linked(run.paths.current), linked(run.paths.previous)];
    for (const name of readdirSync(run.paths.releases)) {
      if (!kept.includes(name)) remove(join(run.paths.releases, name));
    }
  } catch (error) {
    run.host.log(`the old releases were not deleted: ${said(error)}`);
  }
  try {
    const copies = readdirSync(state)
      .filter((name) => /^bumbo-before-.*\.db$/.test(name))
      .map((name) => ({ path: join(state, name), made: statSync(join(state, name)).mtimeMs }))
      .sort((a, b) => b.made - a.made);
    for (const copy of copies.slice(COPIES_KEPT)) remove(copy.path);
  } catch (error) {
    run.host.log(`the old copies of the database were not deleted: ${said(error)}`);
  }
}

/** `5-end`: the update has failed, and Bumbo runs again. */
async function end(run: Run): Promise<number> {
  run.write({ state: "failed" });
  run.host.log(`the update to ${run.update.tag} failed: ${run.update.reason}`);
  await startService(run);
  return 0;
}

/** The reason of an update that ends at a late start: it says so once, whatever it said before. */
function keptStopping(step: Step, reason: string | null): string {
  if (reason === null) return `step ${step}: ${KEPT_STOPPING}`;
  return reason.includes(KEPT_STOPPING) ? reason : `${reason}; ${KEPT_STOPPING}`;
}

/** Ends an update whose step failed its last try. */
async function fail(run: Run, step: Step, reason: string, check?: Check): Promise<number> {
  if (UNTOUCHED.includes(step)) {
    run.write({ step: "5-end", reason, db: "untouched", attempts: 0 });
  } else {
    await rollBack(run, { step, reason, check });
  }
  return end(run);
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
  const run = runOf(paths, host, found);
  if (found.state !== "running") {
    // The outcome is written, and final: all that may be left to do is to bring Bumbo back.
    await startService(run);
    return 0;
  }
  run.write({ runs: found.runs + 1 });
  run.late = run.update.runs >= LATE_START;
  const named = run.update.step;
  if (named === "5-end") return end(run);
  if (named.startsWith("5-")) {
    await rollBack(run);
    return end(run);
  }
  if (run.late) return fail(run, named, keptStopping(named, run.update.reason));
  const from = TRIED.findIndex(([step]) => step === run.update.step);
  for (const [step, work] of from < 0 ? [] : TRIED.slice(from)) {
    if (run.update.step !== step) {
      const previousBefore = run.update.previousBefore ?? linked(paths.previous) ?? "none";
      run.write({ step, attempts: 0, ...(step === "3-switch" ? { previousBefore } : {}) });
    }
    const why = await tried(run, step, work);
    if (why !== undefined) return fail(run, step, `step ${step}: ${why}`);
    host.log(`step ${step} is made`);
  }
  if (run.update.step !== "4") run.write({ step: "4", attempts: 0 });
  host.log("step 4, waiting for the self-check");
  const check = await awaitCheck(run);
  if (!check || !passes(check, run.update.skipModelCheck)) {
    const why = check ? `the self-check failed: ${check.detail}` : "no self-check was written";
    return fail(run, "4", `step 4: ${why}`, check);
  }
  host.log(`the self-check passed: ${check.detail}`);
  run.write({ state: "checked" });
  host.log(`the update to ${tag} is made`);
  prune(run);
  return 0;
}
