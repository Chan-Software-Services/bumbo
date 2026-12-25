// The command lines of the engine's processes, as the host's other programs can read them.
import { readdirSync, readFileSync } from "node:fs";

const listed = (pid: number, task: string) => `/proc/${pid}/task/${task}/children`;

// A process or a thread of it that ended while it was read started nothing that is still to find.
function children(pid: number): number[] {
  try {
    return readdirSync(`/proc/${pid}/task`).flatMap((task) => {
      try {
        return readFileSync(listed(pid, task), "utf8").split(" ").filter(Boolean).map(Number);
      } catch {
        return [];
      }
    });
  } catch {
    return [];
  }
}

// Every process the engine started, and each that those started: the harness's among them.
function descendants(): number[] {
  // The engine's first thread lives as long as it does, so only a kernel that lists no children
  // fails this read, and such a kernel must not pass the probe.
  readFileSync(listed(process.pid, String(process.pid)));
  const under = (pid: number): number[] =>
    children(pid).flatMap((child) => [child, ...under(child)]);
  return under(process.pid);
}

/**
 * Whether `marker` is among the arguments of a process the engine started, or of one such a process
 * started. Every local user can read a process's command line. It fails on a kernel that does not
 * list a process's children.
 */
export function onACommandLine(marker: string): boolean {
  return descendants().some((pid) => {
    try {
      return readFileSync(`/proc/${pid}/cmdline`, "utf8").includes(marker);
    } catch {
      return false;
    }
  });
}
