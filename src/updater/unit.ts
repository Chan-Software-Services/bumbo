// The supervisor unit of an update, which whoever follows or waits out the update keeps running.
import type { Clock } from "../engine/clock.ts";
import type { ServiceController } from "./port.ts";
import { limited, MINUTE } from "./start.ts";

/**
 * Starts the supervisor unit of the update to `tag`, begun on the release `from`, unless systemd
 * has it loaded: one that waits to be started again is running, as is one that another started
 * first. Returns whether this call started it, and rejects when it is neither loaded nor started.
 */
export async function startUnlessLoaded(
  service: ServiceController,
  clock: Clock,
  { tag, from }: { tag: string; from: string },
): Promise<boolean> {
  const loaded = () =>
    limited(clock, 2 * MINUTE, "the look at the supervisor unit", (signal) =>
      service.unitLoaded(tag, signal),
    );
  if (await loaded()) return false;
  try {
    await limited(clock, 2 * MINUTE, "the start of the supervisor unit", (signal) =>
      service.startUnit(tag, from, signal),
    );
    return true;
  } catch (error) {
    // A start that systemd refused because the unit exists is told by the unit, not by its words.
    if (await loaded().catch(() => false)) return false;
    throw error;
  }
}
