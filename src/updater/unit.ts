// The supervisor unit of an update, which whoever follows or waits out the update keeps running.
import type { Clock } from "../engine/clock.ts";
import type { ServiceController } from "../host/port.ts";
import { limited, MANAGER_ANSWERS_IN, said } from "./start.ts";

/**
 * The service manager did not say whether the supervisor unit is loaded: it may run, and nothing
 * was started.
 */
export class UnitUnseen extends Error {}

/**
 * Starts the supervisor unit of the update to `tag`, begun on the release `from`, unless the
 * service manager has it loaded: one that waits to be started again is running, as is one that
 * another started first. Returns whether this call started it, and rejects when it is neither loaded
 * nor started: with `UnitUnseen` when the manager did not say which, else with what failed the start.
 */
export async function startUnlessLoaded(
  service: ServiceController,
  clock: Clock,
  { tag, from }: { tag: string; from: string },
): Promise<boolean> {
  const loaded = () =>
    limited(clock, MANAGER_ANSWERS_IN, "the look at the supervisor unit", (signal) =>
      service.unitLoaded(tag, signal),
    );
  const seen = await loaded().catch((error) => {
    throw new UnitUnseen(said(error), { cause: error });
  });
  if (seen) return false;
  try {
    await limited(clock, MANAGER_ANSWERS_IN, "the start of the supervisor unit", (signal) =>
      service.startUnit(tag, from, signal),
    );
    return true;
  } catch (error) {
    // A start that was refused because the unit exists is told by the unit, not by the words of it.
    if (await loaded().catch(() => false)) return false;
    throw error;
  }
}
