// Following an update from a terminal: at each read, a step that differs from the last one said is
// said, and the update's supervisor unit is kept running, until it is checked or failed.
import type { Paths } from "../cli/paths.ts";
import type { Clock } from "../engine/clock.ts";
import type { ServiceController } from "../host/port.ts";
import { pause, said } from "./start.ts";
import { startUnlessLoaded, UnitUnseen } from "./unit.ts";
import { readUpdate, type Step, type Update } from "./update.ts";

const READ_EVERY_MS = 5000;

/**
 * Follows the update to `tag` that `update.json` records, and returns it once it has ended. At each
 * read of a running one its supervisor unit is started unless it is loaded, so that a unit that
 * vanished is never followed for good; a start that failed is tried again at the next read. Should
 * that update end between two reads and another to `tag` begin, it says so and follows that one.
 */
export async function followUpdate(
  paths: Paths,
  tag: string,
  { service, clock, say }: { service: ServiceController; clock: Clock; say(line: string): void },
): Promise<Update> {
  let id: string | undefined;
  let step: Step | undefined;
  for (;;) {
    const update = readUpdate(paths.state);
    if (update?.tag !== tag) throw new Error(`update.json no longer records the update to ${tag}`);
    if (id !== undefined && update.updateId !== id) {
      say(`the update ended, and another to ${tag} has begun, which is followed`);
      step = undefined;
    }
    id = update.updateId;
    if (update.step !== step) {
      step = update.step;
      say(`step ${step}`);
    }
    if (update.state !== "running") return update;
    try {
      if (await startUnlessLoaded(service, clock, update)) say("the supervisor is started");
    } catch (error) {
      say(
        error instanceof UnitUnseen
          ? `the supervisor's unit could not be looked at, and is at the next read: ${said(error)}`
          : `the supervisor was not started, and is tried again: ${said(error)}`,
      );
    }
    await pause(clock, READ_EVERY_MS);
  }
}
