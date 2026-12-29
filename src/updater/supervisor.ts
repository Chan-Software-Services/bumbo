// The supervisor: installs the release `update.json` names, one sub-step at a time, and decides
// each from the disk, so that every start of it is a resume.
import { randomUUID } from "node:crypto";
import { existsSync, readdirSync, readFileSync, renameSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import type { Paths } from "../cli/paths.ts";
import { overslept } from "../engine/awake.ts";
import { archivedCommit } from "../engine/release.ts";
import { point } from "../host/link.ts";
import type { Host } from "./port.ts";
import { rollBack, undoneOf } from "./rollback.ts";
import {
  ask,
  copyWhole,
  databaseOf,
  Final,
  isActive,
  keptStopping,
  linked,
  MANAGER_ANSWERS_IN,
  MINUTE,
  releaseOf,
  type Start,
  said,
  savedOf,
  sleep,
  startOf,
  stop,
  stopIfActive,
  tried,
} from "./start.ts";
import { readUpdate, type SelfCheckFile, SLEPT, type Step, selfCheckFile } from "./update.ts";

const GIB = 1024 ** 3;
/** How long step 4 waits, awake, for the new release's self-check, and how often it looks. */
const CHECK_WAIT_MS = 8 * MINUTE;
const CHECK_EVERY_MS = 1000;
/** How long `startService` takes at most: a look at the service, and its start. */
const SERVICE_STARTS_IN = 2 * MANAGER_ANSWERS_IN;
/** The start from which the supervisor no longer tries the step the update names: it has kept stopping. */
const LATE_START = 6;
/** How many copies of the database a made update leaves: its own and the one before. */
const COPIES_KEPT = 2;

/** Step 1: the release's directory holds the tag, at the commit the update names. */
async function clone(start: Start): Promise<void> {
  const { source } = start.host;
  const { tag, commit } = start.update;
  const release = releaseOf(start, tag);
  const partial = `${release}.partial`;
  if (existsSync(release)) {
    // A release the install made is no clone, and tells the start of its commit's name.
    const at = source.head(release) ?? archivedCommit(release);
    if (at !== undefined && commit.startsWith(at)) return;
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
  const database = databaseOf(start);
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

/** Starts the service when it is not active. Best effort: its own restarts mend what this cannot. */
async function startService(start: Start): Promise<void> {
  try {
    if (await isActive(start)) return;
    await ask(start, "the start", (service, signal) => service.start(signal));
  } catch (error) {
    start.host.log(`the service was not started: ${said(error)}`);
  }
}

/** `3-copy`: the database as it is before the new release opens it, whole in its one file. */
async function copy(start: Start): Promise<void> {
  // A service that a restart of the host brought back would write under the copy.
  await stopIfActive(start);
  await copyWhole(start, databaseOf(start), savedOf(start));
}

/** `3-switch`: `previous` names the old release, then `current` the new one. */
async function switchOver(start: Start): Promise<void> {
  const { tag, from } = start.update;
  // A service that a restart of the host brought back is stopped: none runs over a switch.
  await stopIfActive(start);
  if (linked(start.paths.current) === tag) return;
  point(start.paths.previous, releaseOf(start, from));
  point(start.paths.current, releaseOf(start, tag));
}

const checkFile = (start: Start) => selfCheckFile(start.paths.state, start.update.tag);

/** Records that the host slept, at once: a supervisor started after this one is to know of it. */
function recordSleep(start: Start): void {
  if (start.update.reason === SLEPT) return;
  start.write({ reason: SLEPT });
  start.host.log(SLEPT);
}

/** `3-start`: the new release starts, and only the self-check of this start will count. */
async function startRelease(start: Start): Promise<void> {
  rmSync(checkFile(start), { force: true });
  start.write({ attemptId: randomUUID() });
  const slept = overslept(start.host.clock, MANAGER_ANSWERS_IN);
  try {
    await ask(start, "the start", (service, signal) => service.restart(signal));
  } finally {
    if (slept()) recordSleep(start);
  }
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

/** Step 4: waits for the new release to say that it runs, by minutes in which the host is awake. */
async function awaitCheck(start: Start): Promise<SelfCheckFile | undefined> {
  const { clock } = start.host;
  let waited = 0;
  /** Makes a wait of up to `ms`, which counts as no more than that when the host slept in it. */
  const wait = async (ms: number, work: () => Promise<void>) => {
    const began = clock.monotonic();
    const slept = overslept(clock, ms);
    await work();
    const took = clock.monotonic() - began;
    const asleep = slept();
    if (asleep) recordSleep(start);
    waited += asleep ? Math.min(took, ms) : took;
  };
  // A supervisor that was killed here may find the service down, with nothing to write the check.
  await wait(SERVICE_STARTS_IN, () => startService(start));
  for (;;) {
    const check = readCheck(start);
    if (check) return check;
    if (waited >= CHECK_WAIT_MS) return undefined;
    await wait(CHECK_EVERY_MS, () => sleep(start, CHECK_EVERY_MS));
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

/** `5-end`: the update has failed, which its reason says with what of the rollback is undone. */
async function end(start: Start): Promise<number> {
  const undone = undoneOf(start);
  const suffix = undone.length > 0 ? `; rollback incomplete: ${undone.join(", ")}` : "";
  start.write({ state: "failed", reason: `${start.update.reason ?? "no reason"}${suffix}` });
  start.host.log(`the update to ${start.update.tag} failed: ${start.update.reason}`);
  await startService(start);
  return 0;
}

/**
 * Ends an update whose step failed its last try. `SLEPT` is put after `why` when the host slept as
 * the release started, unless its probe failed: such a release is unsafe whenever it is asked.
 */
async function fail(start: Start, step: Step, why: string, check?: SelfCheckFile): Promise<number> {
  // Read here, since the check may be written with no wait of step 4 left to find it.
  const slept = start.update.reason === SLEPT && readCheck(start)?.probe !== "fail";
  const reason = slept ? `${why}; ${SLEPT}` : why;
  if (UNTOUCHED.includes(step)) {
    start.write({ step: "5-end", reason, db: "untouched", attempts: 0 });
  } else {
    await rollBack(start, { step, reason, check });
  }
  return end(start);
}

/**
 * Makes the update that `update.json` records, from the step it names, unless it is to another
 * tag than `tag`, and returns the exit status: 0 once the update has an outcome.
 */
export async function supervise(
  tag: string | undefined,
  paths: Paths,
  host: Host,
): Promise<number> {
  const found = readUpdate(paths.state);
  if (!found) {
    host.log(`${paths.state} records no update`);
    return 0;
  }
  if (tag !== undefined && found.tag !== tag) {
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
  // The reason so far is none or `SLEPT`, which `fail` puts at the end.
  if (start.late) return fail(start, named, keptStopping(named, null));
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
  start.write({ state: "checked", reason: null });
  host.log(`the update to ${found.tag} is made`);
  prune(start);
  return 0;
}
