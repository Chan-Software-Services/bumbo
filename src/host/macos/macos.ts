// The macOS adapter of the host port: a launchd daemon in the system domain, on either processor.
import type { HostSystem } from "../port.ts";
import { sntpConfirmed } from "./clock.ts";
import { launchdGroups } from "./groups.ts";
import { jobsInPlace, launchdAnswers, launchdService, mayControl, PLISTS } from "./launchd.ts";
import { caffeinate, commandLinesUnder } from "./processes.ts";

/** The baseline build of OpenCode runs on an Intel processor without AVX2 too. */
const OPENCODE = {
  arm64: "opencode-darwin-arm64.zip",
  x64: "opencode-darwin-x64-baseline.zip",
};

/**
 * `managed` is whether launchd started this process as one of Bumbo's jobs, rather than somebody at
 * a terminal: a job's process is launchd's own child, since `bin/bumbo` turns into it.
 */
export function macosHost(
  arch: keyof typeof OPENCODE,
  managed: boolean = process.ppid === 1,
): HostSystem {
  return {
    nodeBuild: `darwin-${arch}`,
    opencodeArchive: OPENCODE[arch],
    installFiles: ["deploy/macos"],
    // launchd writes what the service writes to a file as it is.
    stampsLog: false,
    service: (programs, paths) => launchdService(programs, paths, managed),
    commandLinesUnder,
    clockConfirmed: () => sntpConfirmed(),
    checks: () => [jobsInPlace(Object.values(PLISTS)), mayControl(), launchdAnswers()],
    keepAwake: () => caffeinate(),
    groups: (dir) => launchdGroups(dir, managed),
  };
}
