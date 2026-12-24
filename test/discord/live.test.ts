/// <reference types="vite/types/importMeta.d.ts" />
import { it, vi } from "vitest";
import { doorContract } from "../contract/door.ts";
import { type LiveOptions, openLiveDoor } from "./live.ts";

// The door contract on the real Discord, at the Bumbo server (docs/adr/0008). `npm test` meets
// this file too and leaves it out: only `npm run test:live-discord` runs it, and there a run
// that `openLiveDoor()` refuses fails, and is never left out.

/** A stand-in's token file and address, which live-gate.test.ts gives to try this file itself. */
function standIn(): LiveOptions {
  const { BUMBO_LIVE_TOKEN_FILE: tokenFile, BUMBO_LIVE_REST: rest } = process.env;
  if (tokenFile && rest) return { tokenFile, rest };
  // One without the other would send a stand-in's token to Discord, or the real one elsewhere.
  if (tokenFile || rest) {
    throw new Error("BUMBO_LIVE_TOKEN_FILE and BUMBO_LIVE_REST go together, or neither is set.");
  }
  return {};
}

if (import.meta.env.MODE === "live-discord") {
  // The clean-up before and after the run waits out Discord's rate limits.
  vi.setConfig({ hookTimeout: 120_000 });

  doorContract("the Discord door, on the Bumbo server", async () => {
    const live = await openLiveDoor(standIn());
    // The bot's own id: a text that names it disturbs nobody.
    return { ...live, someone: live.botId };
  });
} else {
  it.skip("the live contract run, which only `npm run test:live-discord` starts", () => {});
}
