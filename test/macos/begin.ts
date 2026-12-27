// Begins the update to a made-up tag, as `bumbo update` does once GitHub has told it the commit:
// `node begin.ts <tag> <commit>`, as `bumbo`.
import { homedir } from "node:os";
import { pathsOf } from "../../src/cli/paths.ts";
import { beginUpdate } from "../../src/updater/begin.ts";

const [tag = "", commit = ""] = process.argv.slice(2);
const { outcome } = beginUpdate(
  pathsOf(homedir()),
  { tag, commit, skipModelCheck: false },
  { waitMs: 10_000, now: new Date() },
);
console.log(outcome);
process.exitCode = outcome === "begun" ? 0 : 1;
