import { liveContract } from "./live-contract.ts";

// The live contract run turned to a stand-in for Discord on this machine, for live-gate.test.ts
// to start as a Vitest run of its own. No `npm` script names this file, and `npm test` does not
// find it: it is no `*.test.ts`.
const { BUMBO_LIVE_TOKEN_FILE: tokenFile, BUMBO_LIVE_REST: rest } = process.env;
// One without the other would send a stand-in's token to Discord, or the real one elsewhere.
if (!tokenFile || !rest) {
  throw new Error("A stand-in run needs both BUMBO_LIVE_TOKEN_FILE and BUMBO_LIVE_REST.");
}

liveContract("the Discord door, on a stand-in", { tokenFile, rest });
