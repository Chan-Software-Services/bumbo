// Step 5, the way back to the old release.
import type { Check, Run } from "./supervisor.ts";
import type { Step } from "./update.ts";

/** What ended a step from `3-copy` on. */
export interface Failure {
  step: Step;
  reason: string;
  /** The self-check that failed step 4, when one was written. */
  check?: Check;
}

/**
 * Makes `5-stop` to `5-link`, from the one `update.json` names when it names one of them, and
 * leaves `5-end` to its caller. `failure` is what sends the update here, when it is not a resume.
 */
export async function rollBack(run: Run, failure?: Failure): Promise<void> {
  const from = failure ? `a failure at step ${failure.step}` : `step ${run.update.step}`;
  throw new Error(`the way back from ${from} is not built`);
}
