// launchd's system domain, which Bumbo's service and the supervisor of its updates are jobs of.
// Bumbo's user may ask about a job as itself, and may do five things to its own two by `sudo`.
import { lstatSync } from "node:fs";
import { join } from "node:path";
import type { Paths } from "../../cli/paths.ts";
import { point } from "../link.ts";
import type { Check, ServiceController } from "../port.ts";
import { type Programs, ran } from "../programs.ts";
import { endGroups } from "./groups.ts";

const SERVICE = "com.chan-software-services.bumbo";
const SUPERVISOR = `${SERVICE}.supervisor`;

/** The files that describe the two jobs. launchd starts what is in the first's directory at boot. */
export const PLISTS = {
  service: `/Library/LaunchDaemons/${SERVICE}.plist`,
  supervisor: `/Library/Bumbo/${SUPERVISOR}.plist`,
};

/** The five commands that `sudo` lets Bumbo's user run, letter for letter as its rule has them. */
const COMMANDS = {
  startService: ["/bin/launchctl", "bootstrap", "system", PLISTS.service],
  stopService: ["/bin/launchctl", "bootout", `system/${SERVICE}`],
  killService: ["/bin/launchctl", "kill", "SIGKILL", `system/${SERVICE}`],
  startSupervisor: ["/bin/launchctl", "bootstrap", "system", PLISTS.supervisor],
  stopSupervisor: ["/bin/launchctl", "bootout", `system/${SUPERVISOR}`],
};

/** What `launchctl print` exits with for a job that is not loaded. */
const NOT_LOADED = 113;
/** What `sudo` exits with for a command that it does not run, and `launchctl` for one that is not permitted. */
const REFUSED = 1;
const LOOK_EVERY_MS = 500;
/** 10 seconds of looks. */
const KILL_LOOKS = 20;
const START_TRIES = 3;
const TRY_AGAIN_IN_MS = 1000;

/** Waits that long, or until the signal aborts. */
function pause(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve();
    const done = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal.addEventListener("abort", done, { once: true });
  });
}

/**
 * `managed` is whether this process is one of Bumbo's jobs, and so the supervisor's when it says
 * that its work is done.
 */
export function launchdService(
  programs: Programs,
  paths: Paths,
  managed: boolean,
): ServiceController {
  const sudo = (command: string[], signal: AbortSignal) =>
    programs.run("sudo", ["-n", ...command], { signal });

  async function loaded(label: string, signal: AbortSignal): Promise<boolean> {
    try {
      // By its exit status alone: what it prints is not made to be read by a program.
      await programs.run("launchctl", ["print", `system/${label}`], { signal });
      return true;
    } catch (error) {
      if ((error as { exitCode?: number }).exitCode === NOT_LOADED) return false;
      throw new Error(`launchd did not answer: ${(error as Error).message}`);
    }
  }

  /** Loads the job, which launchd refuses for a moment after it has let go of it. */
  async function bootstrap(command: string[], signal: AbortSignal): Promise<void> {
    for (let tries = 1; ; tries++) {
      try {
        await sudo(command, signal);
        return;
      } catch (error) {
        if (tries === START_TRIES || signal.aborted) throw error;
      }
      await pause(TRY_AGAIN_IN_MS, signal);
    }
  }

  /** Looks until the service is not loaded, and says whether it is so before the wait ends. */
  async function gone(signal: AbortSignal, looks = Number.POSITIVE_INFINITY): Promise<boolean> {
    for (let look = 0; look < looks; look++) {
      await pause(LOOK_EVERY_MS, signal);
      if (signal.aborted) return false;
      try {
        if (!(await loaded(SERVICE, signal))) return true;
      } catch (error) {
        // The end of the wait ended the look too.
        if (signal.aborted) return false;
        throw error;
      }
    }
    return false;
  }

  const start = async (signal: AbortSignal) => {
    if (!(await loaded(SERVICE, signal))) await bootstrap(COMMANDS.startService, signal);
  };

  const stop = async (signal: AbortSignal) => {
    if (await loaded(SERVICE, signal)) {
      let refused = new Error("the service is still loaded");
      try {
        await sudo(COMMANDS.stopService, signal);
      } catch (error) {
        if ((error as { exitCode?: number }).exitCode === REFUSED) throw error;
        // It fails too when launchd is only slow to let go, so the looks decide.
        refused = error as Error;
      }
      if (!(await gone(signal))) throw refused;
    }
    // What the engine started in groups of their own must not run beside what comes next.
    await endGroups(paths.groups.run);
  };

  return {
    // A loaded job runs, or launchd is to start it again.
    active: (signal) => loaded(SERVICE, signal),
    start,
    stop,
    async restart(signal) {
      await stop(signal);
      await start(signal);
    },
    async kill(signal) {
      try {
        await sudo(COMMANDS.killService, signal);
      } catch {
        // It fails for a job with no process, which is to be unloaded all the same.
      }
      let refused = "";
      try {
        await sudo(COMMANDS.stopService, signal);
      } catch (error) {
        refused = `: ${(error as Error).message}`;
      }
      if (!(await gone(signal, KILL_LOOKS))) {
        throw new Error(`the service is still loaded after it was killed${refused}`);
      }
      await endGroups(paths.groups.run);
    },
    // There is one supervisor's job, whichever update it makes.
    unitLoaded: (_tag, signal) => loaded(SUPERVISOR, signal),
    async startUnit(_tag, from, signal) {
      if (await loaded(SUPERVISOR, signal)) throw new Error("the supervisor is loaded already");
      // The release the update began on runs it: `current` moves under it.
      point(paths.supervisor, join(paths.releases, from));
      await bootstrap(COMMANDS.startSupervisor, signal);
    },
    async ended(signal) {
      if (managed) await sudo(COMMANDS.stopSupervisor, signal);
    },
  };
}

/** Why the file is not one that root alone may change: "" when there is none, undefined when it is. */
function faultOf(file: string, owner: number): string | undefined {
  try {
    const { uid, mode } = lstatSync(file);
    // A link's own mode says nothing, and launchd is to read what root put there.
    if ((mode & 0o170000) !== 0o100000) return "what is there is not a file";
    if (uid !== owner) return "the file there is not root's";
    return (mode & 0o022) === 0 ? undefined : "others may write the file there";
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException;
    return code === "ENOENT" ? "" : `it cannot be looked at: ${code}`;
  }
}

/** The files of the two jobs, which root alone may have written. `owner` is root but in a test. */
export function jobsInPlace(files: string[], owner = 0): Check {
  const passed = "Bumbo's launchd jobs are in place";
  for (const file of files) {
    const fault = faultOf(file, owner);
    if (fault === undefined) continue;
    const wrong = fault === "" ? "missing" : "not in place";
    return { passed, failed: `Bumbo's launchd job ${file} is ${wrong}`, fault };
  }
  return { passed, failed: "", fault: undefined };
}

/** The rule that lets Bumbo's user do what an update and `bumbo service` need. It does none of it. */
export function mayControl(): Check {
  const faults = Object.values(COMMANDS).map(
    (command) => ran("sudo", ["-n", "-l", ...command], { name: "sudo" }).fault,
  );
  return {
    passed: "Bumbo may start and stop its own jobs",
    failed: "Bumbo may not start and stop its own jobs",
    fault: faults.find((fault) => fault !== undefined),
  };
}

/** Whether the service is loaded is said and is never a fault: it is not while it is updated. */
export function launchdAnswers(): Check {
  const { status, fault } = ran("launchctl", ["print", `system/${SERVICE}`]);
  const answered = fault === undefined || status === NOT_LOADED;
  return {
    passed: `launchd answers (Bumbo is ${fault === undefined ? "loaded" : "not loaded"})`,
    failed: "launchd does not answer",
    fault: answered ? undefined : fault,
  };
}
