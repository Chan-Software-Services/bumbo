// The process one turn starts, and the directory it starts it in. Nothing private goes in the
// argument list, which any local user can read: the caller passes it on stdin, in the environment
// or in a file of the turn directory.
import { spawn } from "node:child_process";
import { mkdir, mkdtemp, readdir, rm } from "node:fs/promises";
import { join } from "node:path";
import type { ProcessGroups } from "../host/port.ts";
import { HarnessError } from "./port.ts";

/** What every harness runs with: neither CLI updates itself nor calls home. */
export const QUIET = {
  DISABLE_AUTOUPDATER: "1",
  CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
};

/** The service's secrets, by the names its environment holds them under. */
const SECRETS = ["DISCORD_TOKEN"];

/** This process's environment as a turn's process gets it: without the service's secrets. */
export function withoutSecrets(): NodeJS.ProcessEnv {
  return Object.fromEntries(
    Object.entries(process.env).filter(([name]) => !SECRETS.includes(name)),
  );
}

/**
 * Runs `use` with a directory of its own under `root`, open to this user alone, then removes it.
 * `name` is for a harness that needs the same directory again in a later turn.
 */
export async function withTurnDirectory<T>(
  root: string,
  use: (directory: string) => Promise<T>,
  name?: string,
): Promise<T> {
  await mkdir(root, { recursive: true, mode: 0o700 });
  const directory = name === undefined ? await mkdtemp(join(root, "turn-")) : join(root, name);
  // There already when a turn's process was killed before it could remove it.
  if (name !== undefined) await mkdir(directory, { recursive: true, mode: 0o700 });
  try {
    return await use(directory);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

/**
 * Removes every turn directory under `root`, which may not be there. For a start, when no turn is
 * under way: what it finds, an earlier one left when it was killed before it could remove it.
 */
export async function removeTurnDirectories(root: string): Promise<void> {
  const left = await readdir(root).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return [];
    throw error;
  });
  await Promise.all(left.map((name) => rm(join(root, name), { recursive: true, force: true })));
}

export interface Exit {
  /** The exit code, or null when a signal ended it. */
  code: number | null;
  stdout: string;
  stderr: string;
  /** Whether it was killed for taking longer than `timeoutMs`. */
  timedOut: boolean;
}

export interface Command {
  command: string;
  args: string[];
  cwd: string;
  env: NodeJS.ProcessEnv;
  /** Written to stdin, which is then closed. */
  input: string;
  timeoutMs: number;
}

/**
 * Runs a command in a process group of its own, which `groups` is told of, and kills the whole
 * group when it takes too long. It rejects only when the command cannot be started.
 */
function execute(
  { command, args, cwd, env, input, timeoutMs }: Command,
  groups?: ProcessGroups,
): Promise<Exit> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd, env, detached: true });
    if (child.pid !== undefined) groups?.started(child.pid);
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
      stdout += chunk;
    });
    child.stderr.setEncoding("utf8").on("data", (chunk: string) => {
      stderr += chunk;
    });

    const timer = setTimeout(() => {
      timedOut = true;
      try {
        if (child.pid !== undefined) process.kill(-child.pid, "SIGKILL");
      } catch {
        // The group has already ended.
      }
      // A process that left the group may still hold these, and the turn does not wait for it.
      child.stdout.destroy();
      child.stderr.destroy();
    }, timeoutMs);

    child.on("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (child.pid !== undefined) groups?.ended(child.pid);
      resolve({ code, stdout, stderr, timedOut });
    });
    // A command that ends without reading leaves this write nowhere to go, which its exit reports.
    child.stdin.on("error", () => {});
    child.stdin.end(input);
  });
}

/** Runs the process of one turn of `harness`. A run that did not finish is the port's error. */
export async function executeTurn(
  harness: string,
  command: Command,
  groups?: ProcessGroups,
): Promise<Exit> {
  const exit = await execute(command, groups).catch((error: Error) => {
    throw new HarnessError("unavailable", `${harness} did not start: ${error.message}`);
  });
  if (exit.timedOut) throw new HarnessError("timeout");
  return exit;
}
