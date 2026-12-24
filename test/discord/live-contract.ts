/// <reference types="vite/types/importMeta.d.ts" />
import { it, vi } from "vitest";
import { doorContract } from "../contract/door.ts";
import { type LiveOptions, openLiveDoor } from "./live.ts";

/**
 * The door contract on a door that `openLiveDoor()` opens. A plain `vitest run`, as `npm test`
 * is one, leaves it out; in the mode `npm run test:live-discord` sets, a run that
 * `openLiveDoor()` refuses fails, and is never left out.
 */
export function liveContract(name: string, options: LiveOptions = {}): void {
  if (import.meta.env.MODE !== "live-discord") {
    it.skip("the live contract run, which only `npm run test:live-discord` starts", () => {});
    return;
  }
  // The clean-up before and after the run waits out Discord's rate limits.
  vi.setConfig({ hookTimeout: 120_000 });

  doorContract(name, async () => {
    const live = await openLiveDoor(options);
    // The bot's own id: a text that names it disturbs nobody.
    return { ...live, someone: live.botId };
  });
}
