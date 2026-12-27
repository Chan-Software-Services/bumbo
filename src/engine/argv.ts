import { thisHost } from "../host/this-host.ts";

/**
 * Whether `marker` is among the arguments of a process the engine started, or of one such a process
 * started. Every local user can read a process's command line. It fails on a host that cannot list
 * those processes: such a host must not pass the probe.
 */
export function onACommandLine(marker: string): boolean {
  return thisHost()
    .commandLinesUnder(process.pid)
    .some((line) => line.includes(marker));
}
