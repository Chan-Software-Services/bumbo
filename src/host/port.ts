// The host port: everything Bumbo asks of the kind of system it runs on. Each has an adapter in a
// directory beside this file, and `this-host.ts` picks the one of the host the process runs on.
import type { Paths } from "../cli/paths.ts";
import type { Programs } from "./programs.ts";

/**
 * Bumbo's service and the supervisor units of its updates, as the host's service manager runs them.
 * Each call rejects when it could not be made.
 */
export interface ServiceController {
  /** Whether the service runs, is about to, or waits to be started again. */
  active(signal: AbortSignal): Promise<boolean>;
  start(signal: AbortSignal): Promise<void>;
  stop(signal: AbortSignal): Promise<void>;
  restart(signal: AbortSignal): Promise<void>;
  /** Kills the service's processes at once, for when a stop did not end them. */
  kill(signal: AbortSignal): Promise<void>;
  /**
   * Whether the supervisor unit of the update to `tag` is loaded: it runs, or waits to be started
   * again. One that has ended for good is unloaded, and so is not.
   */
  unitLoaded(tag: string, signal: AbortSignal): Promise<boolean>;
  /**
   * Starts the supervisor unit of the update to `tag`, run by the release `from`, which is the one
   * the update began on. It rejects when the unit exists already.
   */
  startUnit(tag: string, from: string, signal: AbortSignal): Promise<void>;
  /** The supervisor unit that asks has done its work, and is not to be started again. */
  ended(signal: AbortSignal): Promise<void>;
}

/** One thing `bumbo doctor` looked at, and the words it says of it. */
export interface Check {
  /** Said after `ok`. */
  passed: string;
  /** Said after `FAIL`, before the fault. */
  failed: string;
  /** What is wrong, or undefined when nothing is. */
  fault: string | undefined;
}

/**
 * The process groups that a job starts. The host may not end them when the job itself is killed,
 * so that the job's next start has to.
 */
export interface ProcessGroups {
  /** The group that the process `pid` leads has been started. */
  started(pid: number): void;
  /** The process `pid`, which led a group, has ended. */
  ended(pid: number): void;
  /** Kills what an earlier run of the job left when it was killed. */
  endLeft(): void;
}

export interface HostSystem {
  /** This kind of host as Node's builds are named, such as `linux-x64`. */
  nodeBuild: string;
  /** The archive of an OpenCode release for this kind of host. */
  opencodeArchive: string;
  /**
   * The paths in a release's tree that only the install puts in place on the host, each a file or a
   * directory with all that is in it. An update by itself is not made to a release that changes one
   * of them. So a release whose install has something new to do as administrator also changes one of
   * these files, if only a comment in it: nothing else holds that release back for the install.
   */
  installFiles: string[];
  /** Whether what the service writes is kept with its time already. */
  stampsLog: boolean;
  service(programs: Programs, paths: Paths): ServiceController;
  /**
   * The command line of each process `pid` started, and of each that those started. Throws when it
   * cannot list them.
   */
  commandLinesUnder(pid: number): string[];
  /** Whether the wall clock is confirmed right. No answer is a no. */
  clockConfirmed(): Promise<boolean>;
  /** What `bumbo doctor` checks of this kind of host. */
  checks(paths: Paths): Check[];
  /** Keeps the host from idle sleep until this process ends. Best effort. */
  keepAwake(): void;
  /**
   * The process groups that a job starts, recorded in `dir` where the host does not end them with
   * the job.
   */
  groups(dir: string): ProcessGroups;
}
