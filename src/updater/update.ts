// `app/state/update.json`: the one record of an update, which its supervisor writes before each
// sub-step and the engine reads.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { writeAtomically } from "../home/home.ts";

/** The sub-steps of an update, in the order an update that fails at step 4 passes through them. */
export const STEPS = [
  "1",
  "2",
  "3-stop",
  "3-copy",
  "3-switch",
  "3-start",
  "4",
  "5-stop",
  "5-copy",
  "5-checkpoint",
  "5-clear",
  "5-swap",
  "5-link",
  "5-end",
] as const;

export type Step = (typeof STEPS)[number];

// The supervisor that writes it is of the release being replaced, so a release must read the shape
// the one before it writes, or the update to it fails.
const Shape = z.strictObject({
  /** The release being installed. */
  tag: z.string().min(1),
  /** Names this one update, and never changes. */
  updateId: z.string().min(1),
  /** The commit the tag is to be at. */
  commit: z.string().min(1),
  /** The release `current` pointed at when the update began. */
  from: z.string().min(1),
  /** Where `previous` pointed before the switch: a release's name or `none`; null until `3-switch`. */
  previousBefore: z.string().min(1).nullable(),
  /** The sub-step being made, or the last one made when the update has ended. */
  step: z.enum(STEPS),
  state: z.enum(["running", "checked", "failed"]),
  /** Why the update failed; null or `SLEPT` until it has. */
  reason: z.string().nullable(),
  /** Whether it failed for the model alone, so that Daniel may install it anyway. */
  modelOnly: z.boolean(),
  /** `failed` when the rollback could not stop the service. */
  stop: z.literal("failed").nullable(),
  /** What a failed update did to the database. */
  db: z.enum(["untouched", "kept", "restored"]).nullable(),
  /** Whether a self-check whose model did not answer passes. */
  skipModelCheck: z.boolean(),
  /** The failed tries of the step. */
  attempts: z.number().int().min(0),
  /** The supervisor's starts on this update while it ran. */
  runs: z.number().int().min(0),
  /** Names the start of the new release whose self-check counts; also the restore marker. */
  attemptId: z.string().min(1),
  /** When it was last written. */
  at: z.string(),
});

export type Update = z.infer<typeof Shape>;

/**
 * What the `reason` says once the host slept while the new release started. The reason of an update
 * that then failed has it too, unless the release's probe failed: the failure need not be the
 * release's.
 */
export const SLEPT = "the host slept while the new release started";

const fileIn = (state: string) => join(state, "update.json");

/** The update `state` records, or undefined when it records none. A file that is no update throws. */
export function readUpdate(state: string): Update | undefined {
  let content: string;
  try {
    content = readFileSync(fileIn(state), "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
  const read = Shape.safeParse(JSON.parse(content));
  if (!read.success) {
    throw new Error(`${fileIn(state)} is no update: ${z.prettifyError(read.error)}`);
  }
  return read.data;
}

/** Writes the update whole, so that a crash leaves the one before it or this one. */
export function writeUpdate(state: string, update: Update): void {
  writeAtomically(fileIn(state), `${JSON.stringify(Shape.parse(update), null, 2)}\n`);
}

/** What the engine of a release writes of its start's self-check, for the supervisor to read. */
export interface SelfCheckFile {
  tag: string;
  /** The `attemptId` of the update that started the release, or empty when no update did. */
  attemptId: string;
  /**
   * The `updateId` of the update to this release that `update.json` records. When it records none,
   * the one the file had before, or empty.
   */
  updateId: string;
  at: string;
  door: boolean;
  model: boolean;
  probe: "pass" | "fail" | "skipped";
  detail: string;
}

/** Where the self-check of the release `tag` is written. */
export const selfCheckFile = (state: string, tag: string) => join(state, `selfcheck-${tag}.json`);

/** The `updateId` in the self-check file of the release `tag`, when it can be read and holds one. */
export function selfCheckUpdateId(state: string, tag: string): string | undefined {
  try {
    const check: Partial<SelfCheckFile> = JSON.parse(
      readFileSync(selfCheckFile(state, tag), "utf8"),
    );
    return check.updateId;
  } catch {
    return undefined;
  }
}

/** An update as it is before its supervisor first starts. */
export function freshUpdate(given: {
  tag: string;
  commit: string;
  from: string;
  skipModelCheck: boolean;
  updateId: string;
  attemptId: string;
  at: Date;
}): Update {
  return {
    tag: given.tag,
    updateId: given.updateId,
    commit: given.commit,
    from: given.from,
    previousBefore: null,
    step: "1",
    state: "running",
    reason: null,
    modelOnly: false,
    stop: null,
    db: null,
    skipModelCheck: given.skipModelCheck,
    attempts: 0,
    runs: 0,
    attemptId: given.attemptId,
    at: given.at.toISOString(),
  };
}
