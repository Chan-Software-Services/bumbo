// One start of the supervisor on an update, and what its steps and its rollback are made with.
import { readlinkSync, renameSync, rmSync } from "node:fs";
import { basename, join } from "node:path";
import type { Paths } from "../cli/paths.ts";
import type { Clock } from "../engine/clock.ts";
import type { ServiceController } from "../host/port.ts";
import type { Host } from "./port.ts";
import { type Step, type Update, writeUpdate } from "./update.ts";

export const MINUTE = 60_000;
/** How many times a step is tried. */
const TRIES = 3;
const RETRY_DELAY_MS = 30_000;
const KEPT_STOPPING = "the supervisor kept stopping";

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

export function startOf(paths: Paths, host: Host, update: Update): Start {
  const start: Start = {
    paths,
    host,
    update,
    late: false,
    write(change) {
      start.update = { ...start.update, ...change, at: host.clock.now().toISOString() };
      writeUpdate(paths.state, start.update);
    },
    limited: (ms, what, work) => limited(host.clock, ms, what, work),
  };
  return start;
}

/** Runs `work`, which is `what`, for no longer than `ms` by the clock: past it, it is stopped and has failed. */
export async function limited<T>(
  clock: Clock,
  ms: number,
  what: string,
  work: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  const limit = new AbortController();
  const cancel = clock.after(ms, async () => limit.abort());
  try {
    // The work ends once it is stopped, so nothing of it runs on beside the next try.
    return await work(limit.signal);
  } catch (error) {
    if (!limit.signal.aborted) throw error;
    throw new Error(`${what} took longer than ${ms / MINUTE} minutes`);
  } finally {
    cancel();
  }
}

/** A failure that no further try of its step would mend. */
export class Final extends Error {}

export const said = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** Ends once `ms` have passed by the clock. */
export function pause(clock: Clock, ms: number): Promise<void> {
  return new Promise((resolve) => {
    clock.after(ms, async () => resolve());
  });
}

export const sleep = (start: Start, ms: number) => pause(start.host.clock, ms);

export const releaseOf = (start: Start, name: string) => join(start.paths.releases, name);

/** Bumbo's database, which only a stopped service leaves to the supervisor. */
export const databaseOf = (start: Start) => join(start.paths.home, "store/bumbo.db");

/** The database as it was before the update, which `3-copy` saved. */
export const savedOf = (start: Start) =>
  join(start.paths.state, `bumbo-before-${start.update.tag}.db`);

/** The release a link names, or undefined when there is no such link. */
export function linked(link: string): string | undefined {
  try {
    return basename(readlinkSync(link));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

/** Removes the `-wal` and `-shm` beside a database's file. */
export function removeWal(database: string): void {
  for (const suffix of ["-wal", "-shm"]) rmSync(database + suffix, { force: true });
}

/** Removes a database's file, and the `-wal` and `-shm` beside it. */
export function removeDatabase(database: string): void {
  rmSync(database, { force: true });
  removeWal(database);
}

/**
 * Copies the database at `from`, which nothing holds, to `to`, whole in its one file: it is made
 * aside, where `finish` may still write to it, and renamed once nothing of it is left in a `-wal`.
 */
export async function copyWhole(
  start: Start,
  from: string,
  to: string,
  finish?: (partial: string) => void,
): Promise<void> {
  const { disk } = start.host;
  const partial = `${to}.partial`;
  // What a try that was killed left is no part of this one's copy.
  removeDatabase(partial);
  try {
    await start.limited(15 * MINUTE, "the copy", (signal) => disk.copy(from, partial, signal));
    finish?.(partial);
    const busy = disk.checkpoint(partial);
    if (busy !== 0) throw new Error(`the copy's checkpoint was busy (${busy})`);
    removeWal(partial);
    renameSync(partial, to);
  } catch (error) {
    // A half copy may be all that fills the disk, and `update.json` is written next.
    try {
      removeDatabase(partial);
    } catch {
      // The try failed for `error`, whatever is left of it.
    }
    throw error;
  }
}

/** How long the service manager is given to answer one thing asked of it. */
export const MANAGER_ANSWERS_IN = 2 * MINUTE;

/** Asks one thing of the service, `what`, and gives its manager two minutes to answer. */
export function ask<T>(
  start: Start,
  what: string,
  of: (service: ServiceController, signal: AbortSignal) => Promise<T>,
): Promise<T> {
  return start.limited(MANAGER_ANSWERS_IN, what, (signal) => of(start.host.service, signal));
}

/**
 * Stops the service: nothing writes to the database once it has. A stop that failed is made again
 * when the service is gone all the same, since it ends what the service left running too.
 */
export async function stop(start: Start): Promise<void> {
  const once = () => ask(start, "the stop", (service, signal) => service.stop(signal));
  try {
    await once();
  } catch (error) {
    if (await isActive(start)) throw error;
    await once();
  }
}

export const isActive = (start: Start) =>
  ask(start, "the look at the service", (service, signal) => service.active(signal));

/** Stops a service that a restart of the host brought back. */
export async function stopIfActive(start: Start): Promise<void> {
  if (await isActive(start)) await stop(start);
}

/** Makes the step until it passes, and returns why it failed when its last try does. */
export async function tried(start: Start, step: Step, work: (start: Start) => Promise<void>) {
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

/** The reason of an update that ends at a late start: it says so once, whatever it said before. */
export function keptStopping(step: Step, reason: string | null): string {
  if (reason === null) return `step ${step}: ${KEPT_STOPPING}`;
  return reason.includes(KEPT_STOPPING) ? reason : `${reason}; ${KEPT_STOPPING}`;
}
