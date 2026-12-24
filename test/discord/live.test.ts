import { liveContract } from "./live-contract.ts";

// The door contract on the real Discord, at the Bumbo server (docs/adr/0008). `npm test` meets
// this file too and leaves it out: only `npm run test:live-discord` runs it. It names no address
// and no token file, so it meets Discord's own address with the token file under the home
// directory: a stand-in is tried through live-stand-in.ts.
liveContract("the Discord door, on the Bumbo server");
