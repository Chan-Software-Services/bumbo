// Fails when the code names a system or a door outside its adapter, in a comment too: what Bumbo
// asks of the host goes through the host port, and what it says to Daniel through the door port. It
// goes by the names listed here, and sees no other path or program of a system and no other word of
// a door: a new one is added with its adapter.
import { execFileSync } from "node:child_process";
import { lstatSync, readFileSync } from "node:fs";
import { join } from "node:path";

const READ = [
  "src/",
  "bin/",
  "scripts/",
  "deploy/install.sh",
  "deploy/uninstall.sh",
  "deploy/shared.sh",
];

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
const DOORS = ["discord"];

/**
 * For each port, the names of its adapters, the files and directories that may have them, and where
 * such a name belongs. A directory ends in a slash.
 */
const PORTS = [
  {
    names: nameOf(SYSTEMS, "/proc/", "process\\.platform"),
    allowed: ["src/host/", "scripts/check-ports.ts"],
    inCode: "src/host/",
    inInstall: "deploy/host/",
  },
  {
    names: nameOf(DOORS),
    allowed: [
      "src/door/discord/",
      "src/door/doors.ts",
      "scripts/check-ports.ts",
      // It looks for a token that leaked, by the token's shape, and says whose it is.
      "scripts/check-no-records.ts",
    ],
    inCode: "src/door/discord/",
    inInstall: "deploy/door/",
  },
];

/**
 * Matches these names, and these patterns as they are. A name counts in any letter case, and as one
 * word of a longer name, as in `isLinux`. The letters around it tell it from a part of another word,
 * such as the first ones of `systemDisk` or `MACHINE`.
 */
function nameOf(names: string[], ...patterns: string[]): RegExp {
  const any = names.join("|");
  const starts = "(?:(?<![A-Za-z])|(?<=[a-z])(?=[A-Z]))";
  const ends = `(?![a-z])(?<!(?:${any.toUpperCase()})(?=[A-Z]))`;
  return new RegExp([`${starts}(?i:${any})${ends}`, ...patterns].join("|"), "g");
}

/** The ports whose adapters' names this file may not have. */
function portsClosedTo(path: string) {
  const isIn = (place: string) => (place.endsWith("/") ? path.startsWith(place) : path === place);
  return PORTS.filter(({ allowed }) => !allowed.some(isIn));
}

function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", args, { cwd, encoding: "utf8", maxBuffer: Number.POSITIVE_INFINITY });
}

function main(): number {
  const root = git(process.cwd(), "rev-parse", "--show-toplevel").trimEnd();
  const tracked = git(root, "ls-files", "-z", "--", ...READ).split("\0");
  const files = tracked.filter(
    (path) =>
      portsClosedTo(path).length > 0 &&
      lstatSync(join(root, path), { throwIfNoEntry: false })?.isFile(),
  );
  const faults = new Set<string>();

  for (const path of files) {
    const ports = portsClosedTo(path);
    for (const [index, line] of readFileSync(join(root, path), "utf8").split("\n").entries()) {
      const found = ports.flatMap((port) =>
        [...line.matchAll(port.names)].map(({ 0: word, index: at }) => ({ word, at, port })),
      );
      for (const { word, port } of found.sort((one, other) => one.at - other.at)) {
        const where = path.startsWith("deploy/") ? port.inInstall : port.inCode;
        faults.add(`${path}:${index + 1}: names ${word}, which belongs to ${where}`);
      }
    }
  }

  if (faults.size === 0) {
    console.log(`check-ports: ${files.length} files, and none names a system or a door.`);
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
