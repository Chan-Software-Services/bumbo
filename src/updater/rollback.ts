// Step 5, the rollback: the old release is put back.
import type { Start } from "./supervisor.ts";
import type { SelfCheckFile, Step } from "./update.ts";

/** What ended a step from `3-copy` on. */
export interface Failure {
  step: Step;
  reason: string;
  /** The self-check that failed step 4, when one was written. */
  check?: SelfCheckFile;
}

/**
 * Makes `5-stop` to `5-link`, from the one `update.json` names when it names one of them, and
 * leaves `5-end` to its caller. `failure` is what sends the update here, when it is not a resume.
 */
export async function rollBack(start: Start, failure?: Failure): Promise<void> {
  const from = failure ? `a failure at step ${failure.step}` : `step ${start.update.step}`;
  throw new Error(`the rollback from ${from} is not built`);
}
