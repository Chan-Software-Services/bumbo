// The processes of the host, as `/proc` shows them to every local user.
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

const descendants = (pid: number): number[] =>
  children(pid).flatMap((child) => [child, ...descendants(child)]);

/**
 * The command line of each process `pid` started, and of each that those started. It throws when
 * `pid` is not there, and on a kernel that does not list a process's children.
 */
export function commandLinesUnder(pid: number): string[] {
  // A process's first thread lives as long as it does, so a kernel that lists children has this.
  readFileSync(listed(pid, String(pid)));
  return descendants(pid).flatMap((child) => {
    try {
      return [readFileSync(`/proc/${child}/cmdline`, "utf8")];
    } catch {
      return [];
    }
  });
}
