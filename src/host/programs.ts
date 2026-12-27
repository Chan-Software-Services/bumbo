// The programs Bumbo runs for what the host does for it.
import { spawn, spawnSync } from "node:child_process";
import type { ProcessGroups } from "./port.ts";

/** Runs programs, each in a process group of its own so that all it started ends with it. */
export interface Programs {
  /**
   * Runs the program to its end and returns what it wrote. It rejects unless the program exits 0,
   * with an error whose `exitCode` is the code when it exited with another. Once `signal` ends it,
   * it rejects when the program has ended, or at once when this user may not end it.
   */
  run(
    command: string,
    args: string[],
    options: { signal: AbortSignal; cwd?: string; env?: NodeJS.ProcessEnv },
  ): Promise<string>;
  /** Ends every program still running. */
  kill(): void;
}

/** Runs programs, and tells `groups` of the group of each. */
export function programs(groups?: ProcessGroups): Programs {
  const running = new Set<number>();
  /** Whether the program is ending: not when it is another user's, who alone may kill it. */
  const end = (pid: number): boolean => {
    try {
      process.kill(-pid, "SIGKILL");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "EPERM") return false;
      // It has ended.
    }
    return true;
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
        const stop = () => {
          if (pid === undefined || end(pid)) return;
          // Nothing here can hasten its end, so nothing waits for it.
          child.stdout.destroy();
          child.stderr.destroy();
          child.unref();
          done(new Error(`${command} ${args[0] ?? ""} may not be ended, and was left to run on`));
        };
        if (pid !== undefined) {
          running.add(pid);
          groups?.started(pid);
        }
        let out = "";
        let err = "";
        child.stdout.setEncoding("utf8").on("data", (chunk) => {
          out += chunk;
        });
        child.stderr.setEncoding("utf8").on("data", (chunk) => {
          err = (err + chunk).slice(-2000);
        });
        let settled = false;
        const done = (error?: Error) => {
          if (settled) return;
          settled = true;
          if (pid !== undefined) {
            running.delete(pid);
            groups?.ended(pid);
          }
          signal.removeEventListener("abort", stop);
          if (error) reject(error);
          else resolve(out);
        };
        child.on("error", (error) => done(new Error(`${command} did not start: ${error.message}`)));
        child.on("close", (code, killedBy) => {
          if (code === 0) return done();
          const how = killedBy ? `was ended by ${killedBy}` : `exited ${code}`;
          const last = err.trim().split("\n").at(-1);
          const error = new Error(`${command} ${args[0] ?? ""} ${how}${last ? `: ${last}` : ""}`);
          done(code === null ? error : Object.assign(error, { exitCode: code }));
        });
        signal.addEventListener("abort", stop, { once: true });
        if (signal.aborted) stop();
      });
    },
    kill() {
      for (const pid of running) end(pid);
    },
  };
}

const ANSWER_LIMIT_MS = 10_000;

export interface Ran {
  /** The code it exited with, when it exited. */
  status: number | null;
  stdout: string;
  /** Why there is no answer to read, when there is none. */
  fault: string | undefined;
}

/** Runs a program that answers at once, for a check of `bumbo doctor`, which says it by `name`. */
export function ran(
  command: string,
  args: string[],
  { name = command, env }: { name?: string; env?: NodeJS.ProcessEnv } = {},
): Ran {
  const { error, status, stdout, stderr } = spawnSync(command, args, {
    encoding: "utf8",
    env,
    timeout: ANSWER_LIMIT_MS,
  });
  if (error) {
    return {
      status,
      stdout: "",
      fault: `${name} did not run: ${(error as NodeJS.ErrnoException).code}`,
    };
  }
  if (status !== 0) {
    return { status, stdout, fault: stderr.trim().split("\n")[0] || `${name} exited ${status}` };
  }
  return { status, stdout, fault: undefined };
}
