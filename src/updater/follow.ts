// Following an update from a terminal: each step it reaches is said, and its supervisor unit is
// kept running, until it is checked or failed.
import type { Paths } from "../cli/paths.ts";
import type { Clock } from "../engine/clock.ts";
import type { ServiceController } from "./port.ts";
import { pause, said } from "./start.ts";
import { startUnlessLoaded } from "./unit.ts";
import { readUpdate, type Step, type Update } from "./update.ts";

const READ_EVERY_MS = 5000;

/**
 * Follows the update to `tag` that `update.json` records, and returns it once it has ended. At each
 * read of a running one its supervisor unit is started unless it is loaded, so that a unit that
 * vanished is never followed for good; a start that failed is tried again at the next read.
 */
export async function followUpdate(
  paths: Paths,
  tag: string,
  { service, clock, say }: { service: ServiceController; clock: Clock; say(line: string): void },
): Promise<Update> {
  let step: Step | undefined;
  for (;;) {
    const update = readUpdate(paths.state);
    if (update?.tag !== tag) throw new Error(`update.json no longer records the update to ${tag}`);
    if (update.step !== step) {
      step = update.step;
      say(`step ${step}`);
    }
    if (update.state !== "running") return update;
    try {
      if (await startUnlessLoaded(service, clock, update)) say("the supervisor is started");
    } catch (error) {
      say(`the supervisor was not started, and is tried again: ${said(error)}`);
    }
    await pause(clock, READ_EVERY_MS);
  }
}
