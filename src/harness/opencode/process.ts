// The process one turn starts, and the directory it starts it in. Nothing private goes in the
// argument list, which any local user can read: the caller passes it on stdin, in the environment
// or in a file of the turn directory.
import { spawn } from "node:child_process";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";

/**
 * Runs `use` with a directory of its own under `root`, open to this user alone, then removes it.
 * `name` is that of an earlier turn's directory, for a harness that needs the same one again.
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
 * Runs a command in a process group of its own, and kills the whole group when it takes too long.
 * It rejects only when the command cannot be started.
 */
export function execute({ command, args, cwd, env, input, timeoutMs }: Command): Promise<Exit> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd, env, detached: true });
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
      resolve({ code, stdout, stderr, timedOut });
    });
    // A command that ends without reading leaves this write nowhere to go, which its exit reports.
    child.stdin.on("error", () => {});
    child.stdin.end(input);
  });
}
