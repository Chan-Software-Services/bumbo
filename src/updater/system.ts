// The supervisor's host as it is: its service manager, git, npm and SQLite.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  createReadStream,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statfsSync,
} from "node:fs";
import { basename, delimiter, join } from "node:path";
import { backup, DatabaseSync } from "node:sqlite";
import { pipeline } from "node:stream/promises";
import type { Paths } from "../cli/paths.ts";
import { DOOR } from "../door/doors.ts";
import { systemClock } from "../engine/clock.ts";
import { plainGitEnv } from "../home/git.ts";
import { parseSettings, SETTINGS_PATH } from "../home/settings.ts";
import { sumKey } from "../host/pins.ts";
import type { HostSystem } from "../host/port.ts";
import type { Programs } from "../host/programs.ts";
import { thisHost } from "../host/this-host.ts";
import { RESTORE_MARKER, RESTORED_WINDOW, windowText } from "../store/restored.ts";
import type { Disk, Host, ReleaseSource } from "./port.ts";

/** The environment a clone runs in: git's plain one, and never asking for a name or a password. */
const gitEnv = (): NodeJS.ProcessEnv => ({ ...plainGitEnv(), GIT_TERMINAL_PROMPT: "0" });

/** Where Node's releases are fetched from. */
const NODE_DIST = "https://nodejs.org/dist";

/** The Node a release pins: its version, and the sum of its tarball for `nodeBuild`. */
function pinnedNode(release: string, nodeBuild: string): { version: string; sha256: string } {
  const pins = JSON.parse(readFileSync(join(release, "deploy/pins.json"), "utf8"));
  const { version, [sumKey(nodeBuild)]: sha256 } = pins?.node ?? {};
  const pinned = typeof version === "string" && /^\d+\.\d+\.\d+$/.test(version);
  if (!pinned || typeof sha256 !== "string" || !/^[0-9a-f]{64}$/.test(sha256)) {
    throw new Error(`${release}/deploy/pins.json pins no Node`);
  }
  return { version, sha256 };
}

async function sha256Of(file: string): Promise<string> {
  const hash = createHash("sha256");
  await pipeline(createReadStream(file), hash);
  return hash.digest("hex");
}

/**
 * Releases cloned from the repository at the address `url` gives when a clone is made, and made
 * ready with the Node each pins for `nodeBuild`, which is fetched from `dist` when `runtime` has
 * none of it.
 */
export function gitSource(
  url: () => string,
  runtime: string,
  programs: Programs,
  { dist = NODE_DIST, nodeBuild = thisHost().nodeBuild } = {},
): ReleaseSource {
  // As the install lays a Node out.
  const nodeOf = (version: string) => join(runtime, `node-v${version}-${nodeBuild}`);
  const withNode = (release: string): NodeJS.ProcessEnv => {
    const bin = join(nodeOf(pinnedNode(release, nodeBuild).version), "bin");
    if (!existsSync(join(bin, "node"))) throw new Error(`${bin}/node is missing`);
    return { ...process.env, PATH: `${bin}${delimiter}${process.env.PATH ?? ""}` };
  };
  /** Fetches the Node `release` pins, made aside and renamed whole, unless the host has it. */
  const fetchNode = async (release: string, signal: AbortSignal) => {
    const { version, sha256 } = pinnedNode(release, nodeBuild);
    const node = nodeOf(version);
    if (existsSync(join(node, "bin/node"))) return;
    const name = basename(node);
    const aside = `${node}.partial`;
    const tarball = join(aside, `${name}.tar.gz`);
    rmSync(aside, { recursive: true, force: true });
    mkdirSync(aside, { recursive: true });
    try {
      const from = `${dist}/v${version}/${name}.tar.gz`;
      const quiet = ["--fail", "--silent", "--show-error", "--location"];
      await programs.run("curl", [...quiet, "--output", tarball, "--", from], { signal });
      const sum = await sha256Of(tarball);
      if (sum !== sha256) {
        throw new Error(
          `Node ${version}'s tarball has sha256 ${sum}, but deploy/pins.json says ${sha256}`,
        );
      }
      await programs.run("tar", ["-xzf", tarball, "-C", aside], { signal });
      rmSync(node, { recursive: true, force: true });
      renameSync(join(aside, name), node);
    } finally {
      rmSync(aside, { recursive: true, force: true });
    }
  };
  return {
    async clone(tag, into, signal) {
      // A clone that stalls ends by itself, well before its time limit.
      const stalled = ["-c", "http.lowSpeedLimit=1000", "-c", "http.lowSpeedTime=60"];
      const quiet = ["-c", "advice.detachedHead=false"];
      const clone = ["clone", "--quiet", "--depth", "1", "--branch", tag, "--", url(), into];
      await programs.run("git", [...stalled, ...quiet, ...clone], { signal, env: gitEnv() });
    },
    head(release) {
      // Asked only of a clone: in a plain directory git would answer for a repository above it.
      if (!existsSync(join(release, ".git"))) return undefined;
      try {
        return execFileSync("git", ["rev-parse", "--verify", "HEAD"], {
          cwd: release,
          encoding: "utf8",
          stdio: ["ignore", "pipe", "ignore"],
          env: gitEnv(),
        }).trim();
      } catch {
        return undefined;
      }
    },
    async install(release, signal) {
      await fetchNode(release, signal);
      const env = withNode(release);
      await programs.run("npm", ["ci", "--omit=dev"], { signal, cwd: release, env });
    },
    async opencode(release, signal) {
      const env = withNode(release);
      await programs.run("node", ["scripts/fetch-opencode.ts"], { signal, cwd: release, env });
    },
  };
}

export function systemDisk(): Disk {
  return {
    free(path) {
      const { bavail, bsize } = statfsSync(path);
      return bavail * bsize;
    },
    async copy(from, to, signal) {
      // Read only: the copy changes nothing of the database it is made from.
      const source = new DatabaseSync(from, { readOnly: true });
      try {
        await backup(source, to, {
          progress: () => {
            // Throwing here is what ends a backup.
            if (signal.aborted) throw new Error("the copy was stopped");
          },
        });
      } finally {
        source.close();
      }
    },
    checkpoint(file) {
      const database = new DatabaseSync(file);
      try {
        const result = database.prepare("PRAGMA wal_checkpoint(TRUNCATE)").get();
        return Number(result?.busy);
      } finally {
        database.close();
      }
    },
    mark(file, marker, window) {
      const database = new DatabaseSync(file);
      try {
        database
          .prepare(
            `INSERT INTO meta (key, value) VALUES ('${RESTORE_MARKER}', ?), ('${RESTORED_WINDOW}', ?) ` +
              "ON CONFLICT (key) DO UPDATE SET value = excluded.value",
          )
          .run(marker, windowText(marker, window));
      } finally {
        database.close();
      }
    },
    marker(file) {
      const database = new DatabaseSync(file, { readOnly: true });
      try {
        const row = database
          .prepare(`SELECT value FROM meta WHERE key = '${RESTORE_MARKER}'`)
          .get();
        return row ? String(row.value) : undefined;
      } finally {
        database.close();
      }
    },
  };
}

/**
 * The repository of releases that the home's settings name, read anew at each call. It throws on
 * settings that no start would take. `bumbo update` asks it as it begins an update, and an update as
 * it fetches its release, both before the service is stopped. An update begun again from a failed
 * one's card does not ask when its release is already there: the start after it refuses them.
 */
export function releaseRepo(paths: Paths): string {
  const settings = parseSettings(readFileSync(join(paths.home, SETTINGS_PATH), "utf8"));
  DOOR.checkIds(settings);
  return settings.releaseRepo;
}

/** What a supervisor run from the command line reaches `system` through, running `programs`. */
export function systemHost(
  paths: Paths,
  log: (line: string) => void,
  system: HostSystem,
  programs: Programs,
): Host {
  // Read at the clone, so that settings that cannot be read fail step 1 and not the supervisor.
  const url = () => `https://github.com/${releaseRepo(paths)}.git`;
  return {
    service: system.service(programs, paths),
    source: gitSource(url, paths.runtime, programs, { nodeBuild: system.nodeBuild }),
    disk: systemDisk(),
    clock: systemClock(),
    log,
  };
}
