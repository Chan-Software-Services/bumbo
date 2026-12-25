// How an update begins, whoever begins it: its `update.json` is written fresh under the update
// lock, and only when none is running.
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { Paths } from "../cli/paths.ts";
import { linked } from "./start.ts";
import { freshUpdate, readUpdate, type Update, writeUpdate } from "./update.ts";

/** SQLite's result when another connection holds the lock past the wait. */
const SQLITE_BUSY = 5;

export type Begun =
  /** The update was written, and has no supervisor yet. */
  | { outcome: "begun"; update: Update }
  /** An update is under way, to this tag or another; nothing was written. */
  | { outcome: "running"; update: Update }
  /** The tag is the release `current` names already; nothing was written. */
  | { outcome: "current" }
  /** Another process held the update lock for the whole wait; nothing was read or written. */
  | { outcome: "held" };

const isHeld = (error: unknown) =>
  // The low byte is the result; the rest of an extended one says which kind of busy.
  ((error as { errcode?: number }).errcode ?? 0) % 256 === SQLITE_BUSY;

/**
 * Begins the update to `tag`, which is at `commit`: under the update lock, waited on for `waitMs`
 * of real time, it reads `update.json` and, when no update is running and `current` names another
 * release, writes a fresh one. The lock is let go before it returns, so it guards the read and the
 * write and nothing else.
 */
export function beginUpdate(
  paths: Pick<Paths, "state" | "current">,
  { tag, commit, skipModelCheck }: { tag: string; commit: string; skipModelCheck: boolean },
  { waitMs, now }: { waitMs: number; now: Date },
): Begun {
  const lock = new DatabaseSync(join(paths.state, "update-lock.db"), { timeout: waitMs });
  try {
    try {
      lock.exec("BEGIN EXCLUSIVE");
    } catch (error) {
      if (isHeld(error)) return { outcome: "held" };
      throw error;
    }
    const before = readUpdate(paths.state);
    if (before?.state === "running") return { outcome: "running", update: before };
    const from = linked(paths.current);
    if (from === undefined) throw new Error(`${paths.current} names no release`);
    if (from === tag) return { outcome: "current" };
    const update = freshUpdate({
      tag,
      commit,
      from,
      skipModelCheck,
      updateId: randomUUID(),
      attemptId: randomUUID(),
      at: now,
    });
    writeUpdate(paths.state, update);
    return { outcome: "begun", update };
  } finally {
    // Closing ends the transaction, and with it the lock, whatever came of the work.
    lock.close();
  }
}
