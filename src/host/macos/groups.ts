// The process groups that Bumbo's jobs start. launchd ends a job's own group with it and no other,
// so each group is recorded in a file, and what a killed job left is ended from the files.
import { spawnSync } from "node:child_process";
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import type { ProcessGroups } from "../port.ts";

const PS = "/bin/ps";
const GONE = Symbol("gone");

/**
 * When the process started, in words that hold whatever the time zone and the language: a process
 * of another start time has only been given the same id. Undefined when `ps` does not say.
 */
function startOf(pid: number, ps: string): string | typeof GONE | undefined {
  const { error, status, stdout } = spawnSync(ps, ["-o", "lstart=", "-p", String(pid)], {
    encoding: "utf8",
    env: { LC_ALL: "C", TZ: "UTC" },
    timeout: 10_000,
  });
  if (error) return undefined;
  const start = stdout.trim();
  if (status === 0 && start !== "") return start;
  return status === 1 && start === "" ? GONE : undefined;
}

/** The groups recorded in `dir`, each by the id of the process that led it. */
function recorded(dir: string): number[] {
  try {
    return readdirSync(dir)
      .filter((name) => /^\d+$/.test(name))
      .map(Number)
      .filter((pid) => pid > 1);
  } catch {
    // No group has been recorded yet.
    return [];
  }
}

/**
 * Kills each group recorded in `dir` that is still the one recorded, and returns those. Each is
 * forgotten, but one that `ps` says nothing of, which is left for the next time.
 */
function endRecorded(dir: string, ps: string): number[] {
  return recorded(dir).filter((pid) => {
    const file = join(dir, String(pid));
    const start = startOf(pid, ps);
    if (start === undefined) return false;
    try {
      if (start !== GONE && start !== readFileSync(file, "utf8")) return false;
      process.kill(-pid, "SIGKILL");
      return true;
    } catch {
      // It has ended, or this user may not end it.
      return false;
    } finally {
      rmSync(file, { force: true });
    }
  });
}

const LOOKS = 100;

/**
 * Kills each group recorded in `dir` by a job that has ended, and waits until they are gone, for
 * 5 seconds at most.
 */
export async function endGroups(dir: string): Promise<void> {
  let left = endRecorded(dir, PS);
  for (let look = 0; look < LOOKS; look++) {
    left = left.filter((pid) => {
      try {
        return process.kill(-pid, 0);
      } catch {
        // Gone, or only not yet waited for, which macOS says with EPERM.
        return false;
      }
    });
    if (left.length === 0) return;
    await sleep(50);
  }
}

/**
 * The groups of the job this process is, recorded in `dir`. A command run beside the job, from a
 * terminal, records nothing and ends nothing: what is recorded is the job's.
 */
export function launchdGroups(dir: string, managed: boolean, ps = PS): ProcessGroups {
  if (!managed) return { started() {}, ended() {}, endLeft() {} };
  return {
    started(pid) {
      const start = startOf(pid, ps);
      if (typeof start !== "string") return;
      try {
        mkdirSync(dir, { recursive: true });
        writeFileSync(join(dir, String(pid)), start);
      } catch {
        // The group runs all the same, and is ended by the process that started it.
      }
    },
    ended(pid) {
      try {
        rmSync(join(dir, String(pid)), { force: true });
      } catch {
        // The record of a group that is gone does no harm.
      }
    },
    endLeft() {
      endRecorded(dir, ps);
    },
  };
}
