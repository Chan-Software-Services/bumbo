// A stand-in for the host's process groups, which notes what it is told.
import type { HostSystem, ProcessGroups } from "../../src/host/port.ts";
import { thisHost } from "../../src/host/this-host.ts";

export interface NotedGroups extends ProcessGroups {
  /** What it was told, in order. A group that was not there when it was said to start is `gone`. */
  told: { said: "started" | "ended" | "gone" | "endLeft"; pid?: number }[];
}

export function notedGroups(): NotedGroups {
  const told: NotedGroups["told"] = [];
  return {
    told,
    started(pid) {
      try {
        // Asks for the group that `pid` leads, and signals nothing.
        process.kill(-pid, 0);
        told.push({ said: "started", pid });
      } catch {
        told.push({ said: "gone", pid });
      }
    },
    ended: (pid) => told.push({ said: "ended", pid }),
    endLeft: () => told.push({ said: "endLeft" }),
  };
}

/** What `notedGroups` is told of one program that was started and has ended. */
export const oneProgram = (groups: NotedGroups) => {
  const pid = groups.told[0]?.pid;
  return [
    { said: "started", pid },
    { said: "ended", pid },
  ];
};

/** This host, whose process groups are stand-ins: `asked` has each that a command asked for. */
export function notedHost() {
  const asked: { dir: string; told: NotedGroups["told"] }[] = [];
  const host: HostSystem = {
    ...thisHost(),
    groups: (dir) => {
      const groups = notedGroups();
      asked.push({ dir, told: groups.told });
      return groups;
    },
  };
  return { host, asked };
}
