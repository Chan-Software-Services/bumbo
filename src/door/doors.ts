// The one place that chooses the door Bumbo talks to Daniel through.
import { DISCORD } from "./discord/kind.ts";
import type { DoorKind } from "./port.ts";

/** Every kind of door there is, by the word that chooses it. */
const DOORS = { discord: DISCORD } satisfies Record<string, DoorKind>;

/**
 * The door that is chosen. It is no setting: v0.1.0 refuses a settings file with a key it does not
 * know, and an update may be rolled back to it. The install reads the same word from
 * `deploy/door/chosen`.
 */
export const CHOSEN: keyof typeof DOORS = "discord";

export const DOOR: DoorKind = DOORS[CHOSEN];
