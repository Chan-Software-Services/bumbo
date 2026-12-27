// The processes of the host, as `ps` shows them to every local user, and the one that keeps it awake.
import { execFileSync, spawn } from "node:child_process";

const LIST = ["-axww", "-o", "pid=", "-o", "ppid=", "-o", "command="];

/**
 * The command line of each process `pid` started, and of each that those started. It throws when
 * `ps` fails, and when `pid` is not in its list.
 */
export function commandLinesUnder(pid: number): string[] {
  const listed = execFileSync("/bin/ps", LIST, {
    encoding: "utf8",
    timeout: 10_000,
    // Every command line of the host, each at its full length.
    maxBuffer: 256 * 1024 * 1024,
  });
  const children = new Map<number, { pid: number; command: string }[]>();
  let found = false;
  let last: { pid: number; command: string } | undefined;
  for (const line of listed.split("\n")) {
    const [, own, parent, command] = /^\s*(\d+)\s+(\d+)\s?(.*)$/.exec(line) ?? [];
    if (own === undefined || command === undefined) {
      // The rest of a command line that holds a line break.
      if (last) last.command += `\n${line}`;
      continue;
    }
    last = { pid: Number(own), command };
    if (last.pid === pid) found = true;
    children.set(Number(parent), [...(children.get(Number(parent)) ?? []), last]);
  }
  if (!found) throw new Error(`ps lists no process ${pid}`);
  const under = (parent: number): string[] =>
    (children.get(parent) ?? []).flatMap((child) => [child.command, ...under(child.pid)]);
  return under(pid);
}

/** Keeps the host from idle sleep until this process ends. One that does not start changes nothing. */
export function caffeinate(program = "/usr/bin/caffeinate"): void {
  spawn(program, ["-i", "-w", String(process.pid)], { stdio: "ignore" })
    .on("error", () => {})
    .unref();
}
