// The supervisor's host as it is: systemd's user manager, git, npm and SQLite.
import { execFileSync, spawn } from "node:child_process";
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
import { systemClock } from "../engine/clock.ts";
import { plainGitEnv } from "../home/git.ts";
import { parseSettings, SETTINGS_PATH } from "../home/settings.ts";
import type { Disk, Host, ReleaseSource, ServiceController } from "./port.ts";

const UNIT = "bumbo.service";
/** The key in the database's `meta` under which a rollback marks its copy. */
const RESTORE_MARKER = "restore_marker";

/** Runs programs, each in a process group of its own so that all it started ends with it. */
export interface Programs {
  /** Runs the program to its end and returns what it wrote; rejects unless it exits 0. */
  run(
    command: string,
    args: string[],
    options: { signal: AbortSignal; cwd?: string; env?: NodeJS.ProcessEnv },
  ): Promise<string>;
  /** Ends every program still running. */
  kill(): void;
}

export function programs(): Programs {
  const running = new Set<number>();
  const end = (pid: number) => {
    try {
      process.kill(-pid, "SIGKILL");
    } catch {
      // It has ended.
    }
  };
  return {
    run(command, args, { signal, cwd, env }) {
      return new Promise((resolve, reject) => {
        const child = spawn(command, args, {
          cwd,
          env,
          detached: true,
          stdio: ["ignore", "pipe", "pipe"],
        });
        const { pid } = child;
        const stop = () => pid !== undefined && end(pid);
        if (pid !== undefined) running.add(pid);
        signal.addEventListener("abort", stop, { once: true });
        if (signal.aborted) stop();
        let out = "";
        let err = "";
        child.stdout.setEncoding("utf8").on("data", (chunk) => {
          out += chunk;
        });
        child.stderr.setEncoding("utf8").on("data", (chunk) => {
          err = (err + chunk).slice(-2000);
        });
        const done = (error?: Error) => {
          if (pid !== undefined) running.delete(pid);
          signal.removeEventListener("abort", stop);
          if (error) reject(error);
          else resolve(out);
        };
        child.on("error", (error) => done(new Error(`${command} did not start: ${error.message}`)));
        child.on("close", (code, killedBy) => {
          if (code === 0) return done();
          const how = killedBy ? `was ended by ${killedBy}` : `exited ${code}`;
          const last = err.trim().split("\n").at(-1);
          done(new Error(`${command} ${args[0] ?? ""} ${how}${last ? `: ${last}` : ""}`));
        });
      });
    },
    kill() {
      for (const pid of running) end(pid);
    },
  };
}

/** The supervisor unit of the update to `tag`, which systemd names with `.service` at its end. */
const unitOf = (tag: string) => `bumbo-update-${tag}`;

/**
 * `bumbo.service` in the user's systemd, and the supervisor units of its updates, each run by a
 * release in `releases`.
 */
export function systemdService(programs: Programs, releases: string): ServiceController {
  const systemctl = (signal: AbortSignal, ...args: string[]) =>
    programs.run("systemctl", ["--user", ...args], { signal });
  return {
    async active(signal) {
      // `show` fails when systemd cannot be asked, where `is-active` would say "not active".
      const state = (await systemctl(signal, "show", "-p", "ActiveState", "--value", UNIT)).trim();
      if (state === "") throw new Error(`systemd did not say what state ${UNIT} is in`);
      // A unit that is starting or stopping still runs, or is about to.
      return state !== "inactive" && state !== "failed";
    },
    async start(signal) {
      await systemctl(signal, "start", UNIT);
    },
    async stop(signal) {
      await systemctl(signal, "stop", UNIT);
    },
    async restart(signal) {
      await systemctl(signal, "restart", UNIT);
    },
    async kill(signal) {
      await systemctl(signal, "kill", "--signal=SIGKILL", UNIT);
    },
    async unitLoaded(tag, signal) {
      const unit = unitOf(tag);
      const state = (await systemctl(signal, "show", "-p", "LoadState", "--value", unit)).trim();
      if (state === "") throw new Error(`systemd did not say whether ${unit} is loaded`);
      // True of a unit waiting out its `RestartSec` too; `--collect` unloads one that has ended.
      return state === "loaded";
    },
    async startUnit(tag, from, signal) {
      // The release the update began on runs it, by its own directory: `current` moves under it.
      const supervise = [join(releases, from, "bin/bumbo"), "supervise", tag];
      const restarted = ["-p", "Restart=on-failure", "-p", "RestartSec=10"];
      const unit = ["--user", `--unit=${unitOf(tag)}`, "--collect"];
      await programs.run("systemd-run", [...unit, ...restarted, ...supervise], { signal });
    },
  };
}

/** The environment a clone runs in: git's plain one, and never asking for a name or a password. */
const gitEnv = (): NodeJS.ProcessEnv => ({ ...plainGitEnv(), GIT_TERMINAL_PROMPT: "0" });

/** Where Node's releases are fetched from. */
const NODE_DIST = "https://nodejs.org/dist";

/** The Node a release pins: its version, and the sum of its tarball for this kind of host. */
function pinnedNode(release: string): { version: string; sha256: string } {
  const pins = JSON.parse(readFileSync(join(release, "deploy/pins.json"), "utf8"));
  const { version, sha256 } = pins?.node ?? {};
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
 * ready with the Node each pins, which is fetched from `dist` when `runtime` has none of it.
 */
export function gitSource(
  url: () => string,
  runtime: string,
  programs: Programs,
  dist: string = NODE_DIST,
): ReleaseSource {
  // As the install lays a Node out.
  const nodeOf = (version: string) => join(runtime, `node-v${version}-linux-x64`);
  const withNode = (release: string): NodeJS.ProcessEnv => {
    const bin = join(nodeOf(pinnedNode(release).version), "bin");
    if (!existsSync(join(bin, "node"))) throw new Error(`${bin}/node is missing`);
    return { ...process.env, PATH: `${bin}${delimiter}${process.env.PATH ?? ""}` };
  };
  /** Fetches the Node `release` pins, made aside and renamed whole, unless the host has it. */
  const fetchNode = async (release: string, signal: AbortSignal) => {
    const { version, sha256 } = pinnedNode(release);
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
    mark(file, marker) {
      const database = new DatabaseSync(file);
      try {
        database
          .prepare(
            `INSERT INTO meta (key, value) VALUES ('${RESTORE_MARKER}', ?) ` +
              "ON CONFLICT (key) DO UPDATE SET value = excluded.value",
          )
          .run(marker);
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

/** The repository of releases that the home's settings name, read anew at each call. */
export const releaseRepo = (paths: Paths): string =>
  parseSettings(readFileSync(join(paths.home, SETTINGS_PATH), "utf8")).releaseRepo;

/** The host a supervisor run from the command line works on, and the way to end what it started. */
export function systemHost(paths: Paths, log: (line: string) => void) {
  const started = programs();
  // Read at the clone, so that settings that cannot be read fail step 1 and not the supervisor.
  const url = () => `https://github.com/${releaseRepo(paths)}.git`;
  const host: Host = {
    service: systemdService(started, paths.releases),
    source: gitSource(url, paths.runtime, started),
    disk: systemDisk(),
    clock: systemClock(),
    log,
  };
  return { host, kill: () => started.kill() };
}
