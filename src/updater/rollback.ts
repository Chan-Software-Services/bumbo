// Step 5, the rollback: the old release is put back, and the database as it was before the update.
import { existsSync, renameSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { point } from "../host/link.ts";
import {
  ask,
  copyWhole,
  databaseOf,
  isActive,
  keptStopping,
  linked,
  releaseOf,
  removeDatabase,
  removeWal,
  type Start,
  said,
  savedOf,
  stop,
  stopIfActive,
  tried,
} from "./start.ts";
import type { SelfCheckFile, Step, Update } from "./update.ts";

/** What ended a step from `3-copy` on. */
export interface Failure {
  step: Step;
  reason: string;
  /** The self-check that failed step 4, when one was written. */
  check?: SelfCheckFile;
}

const SUB_STEPS = ["5-stop", "5-copy", "5-checkpoint", "5-clear", "5-swap", "5-link"] as const;
type SubStep = (typeof SUB_STEPS)[number];
type Work = (start: Start) => Promise<void>;

const isSubStep = (step: Step): step is SubStep => SUB_STEPS.some((sub) => sub === step);

/** The steps that fail before the new release has run: it wrote nothing to the database. */
const BEFORE_THE_NEW_RELEASE: Step[] = ["3-copy", "3-switch"];

/** The saved database on its way back, whole and marked once it has this name. */
const restoreOf = (start: Start) => join(start.paths.state, "bumbo.db.restore");

/** `5-stop`: the service is stopped, or its processes killed when a stop does not end them. */
async function stopOrKill(start: Start): Promise<void> {
  let refused: string | undefined;
  try {
    await stop(start);
  } catch (error) {
    refused = said(error);
  }
  if (!(await isActive(start))) return;
  await ask(start, "the kill", (service, signal) => service.kill(signal));
  if (!(await isActive(start))) return;
  throw new Error(`the service outlived its stop${refused ? ` (${refused})` : ""} and a kill`);
}

/** `5-copy`: the saved database lies ready in the state directory, marked as this update's. */
async function copyBack(start: Start): Promise<void> {
  const restore = restoreOf(start);
  removeDatabase(restore);
  // The saved copy was made after the older release stopped and before the newer one ran.
  const from = statSync(savedOf(start)).mtime;
  await copyWhole(start, savedOf(start), restore, (partial) =>
    start.host.disk.mark(partial, start.update.attemptId, { from, to: start.host.clock.now() }),
  );
}

/** `5-checkpoint`: all the newer database holds is in its one file. */
async function checkpoint(start: Start): Promise<void> {
  const busy = start.host.disk.checkpoint(databaseOf(start));
  if (busy !== 0) throw new Error(`the database's checkpoint was busy (${busy})`);
}

/** `5-clear`: nothing of the newer database is left to be read into the saved one. */
async function clear(start: Start): Promise<void> {
  removeWal(databaseOf(start));
}

/** Whether `bumbo.db` is the saved database, as this update's rollback marked it. */
const isRestored = (start: Start) =>
  start.host.disk.marker(databaseOf(start)) === start.update.attemptId;

/** `5-swap`: `bumbo.db` is the saved database, in one rename. */
async function swap(start: Start): Promise<void> {
  const restore = restoreOf(start);
  // No copy is left where a start that stopped after the rename begins again.
  if (existsSync(restore)) renameSync(restore, databaseOf(start));
  if (!isRestored(start)) throw new Error("bumbo.db does not hold the rollback's restore marker");
}

/** `5-link`: the links are as they were before the update. */
async function linkBack(start: Start): Promise<void> {
  const { paths } = start;
  const { from, previousBefore } = start.update;
  if (linked(paths.current) !== from) point(paths.current, releaseOf(start, from));
  if (previousBefore === "none") rmSync(paths.previous, { force: true });
  else if (previousBefore !== null && linked(paths.previous) !== previousBefore) {
    point(paths.previous, releaseOf(start, previousBefore));
  }
}

const WORK: Record<SubStep, Work> = {
  "5-stop": stopOrKill,
  "5-copy": copyBack,
  "5-checkpoint": checkpoint,
  "5-clear": clear,
  "5-swap": swap,
  "5-link": linkBack,
};

/** What `update.json` records once a sub-step is over: how it ended, and the one that follows. */
function after(start: Start, step: SubStep, made: boolean): Partial<Update> {
  const untouched = start.update.db === "untouched";
  const kept = untouched ? "untouched" : "kept";
  if (step === "5-link") return { step: "5-end", attempts: 0 };
  if (step === "5-stop") {
    // With a service that may still write, neither the database nor the links are touched.
    if (!made) return { step: "5-end", stop: "failed", db: kept, attempts: 0 };
    return { step: untouched ? "5-link" : "5-copy", attempts: 0 };
  }
  if (!made) return { step: "5-link", db: "kept", attempts: 0 };
  if (step === "5-swap") return { step: "5-link", db: "restored", attempts: 0 };
  return { step: SUB_STEPS[SUB_STEPS.indexOf(step) + 1], attempts: 0 };
}

/** Whether the sub-step is made, whatever its tries say: only the swap can be seen to be. */
function seenMade(start: Start, step: SubStep): boolean {
  if (step !== "5-swap") return false;
  try {
    return isRestored(start);
  } catch {
    return false;
  }
}

/** A service that a restart of the host brought back is stopped before the sub-step's work. */
const stoppedFirst =
  (work: Work): Work =>
  async (start) => {
    await stopIfActive(start);
    await work(start);
  };

/**
 * Makes `5-stop` to `5-link`, from the one `update.json` names when it names one of them, and
 * leaves `5-end` to its caller. `failure` is what sends the update here, when it is not a resume.
 */
export async function rollBack(start: Start, failure?: Failure): Promise<void> {
  let resumed = failure === undefined;
  if (failure) {
    const { check, step, reason } = failure;
    // One write, with nothing awaited before it: a start that stops here finds step 5 named.
    start.write({
      step: "5-stop",
      attempts: 0,
      reason,
      ...(BEFORE_THE_NEW_RELEASE.includes(step) ? { db: "untouched" as const } : {}),
      ...(check?.door && check.probe !== "fail" && !check.model ? { modelOnly: true } : {}),
    });
  } else if (start.late && isSubStep(start.update.step)) {
    const named = start.update.step;
    const reason = keptStopping(named, start.update.reason);
    start.write({ ...after(start, named, seenMade(start, named)), reason });
  }
  for (let step = start.update.step; isSubStep(step); step = start.update.step) {
    const work = resumed && step !== "5-stop" ? stoppedFirst(WORK[step]) : WORK[step];
    resumed = false;
    const why = await tried(start, step, work);
    // A swap whose rename an earlier start made is made, also when no try now got as far as it.
    const made = why === undefined || seenMade(start, step);
    start.host.log(made ? `step ${step} is made` : `step ${step} failed: ${why}`);
    start.write(after(start, step, made));
  }
}

/** What of the rollback is undone, as the update's reason names it at its end. */
export function undoneOf(start: Start): string[] {
  const { stop: stopped, db, from } = start.update;
  let current: string | undefined;
  try {
    current = linked(start.paths.current);
  } catch {
    // A link that cannot be read is not one that is seen to point at the old release.
  }
  return [
    ...(stopped === "failed" ? ["stop"] : []),
    ...(db === "kept" ? ["database"] : []),
    ...(current === from ? [] : ["current"]),
  ];
}
