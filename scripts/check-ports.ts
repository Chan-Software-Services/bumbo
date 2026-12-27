// Fails when the code names a system outside its adapter, in a comment too: what Bumbo asks of the
// host goes through the host port. It goes by the names listed here, and sees no other path or
// program of a system: a new one is added with its adapter.
import { execFileSync } from "node:child_process";
import { lstatSync, readFileSync } from "node:fs";
import { join } from "node:path";

const READ = ["src/", "bin/", "scripts/", "deploy/install.sh", "deploy/uninstall.sh"];

const SYSTEMS = [
  "linux",
  "darwin",
  "macos",
  "systemd",
  "systemctl",
  "journalctl",
  "loginctl",
  "timedatectl",
  "launchd",
  "launchctl",
  "dscl",
  "macbook",
  "mac",
];
const ALLOWED = ["src/host/", "scripts/check-ports.ts"];

// A name counts in any letter case, and as one word of a longer name, as in `isLinux`. The letters
// around it tell it from a part of another word, such as the first ones of `systemDisk` or `MACHINE`.
const STARTS = "(?:(?<![A-Za-z])|(?<=[a-z])(?=[A-Z]))";
const ENDS = `(?![a-z])(?<!(?:${SYSTEMS.join("|").toUpperCase()})(?=[A-Z]))`;
const NAME = new RegExp(`${STARTS}(?i:${SYSTEMS.join("|")})${ENDS}|/proc/|process\\.platform`, "g");

function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", args, { cwd, encoding: "utf8", maxBuffer: Number.POSITIVE_INFINITY });
}

function main(): number {
  const root = git(process.cwd(), "rev-parse", "--show-toplevel").trimEnd();
  const tracked = git(root, "ls-files", "-z", "--", ...READ).split("\0");
  const files = tracked.filter(
    (path) =>
      !ALLOWED.some((place) => path.startsWith(place)) &&
      lstatSync(join(root, path), { throwIfNoEntry: false })?.isFile(),
  );
  const faults = new Set<string>();

  for (const path of files) {
    const where = path.startsWith("deploy/") ? "deploy/host/" : "src/host/";
    for (const [index, line] of readFileSync(join(root, path), "utf8").split("\n").entries()) {
      for (const [word] of line.matchAll(NAME)) {
        faults.add(`${path}:${index + 1}: names ${word}, which belongs to ${where}`);
      }
    }
  }

  if (faults.size === 0) {
    console.log(`check-ports: ${files.length} files, and none names a system.`);
    return 0;
  }
  for (const fault of faults) console.error(fault);
  console.error(
    `check-ports: ${faults.size} ${faults.size === 1 ? "name" : "names"} out of place.`,
  );
  return 1;
}

try {
  process.exitCode = main();
} catch (error) {
  console.error(`check-ports: ${(error as Error).message}`);
  process.exitCode = 1;
}
