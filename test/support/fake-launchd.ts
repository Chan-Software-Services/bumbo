import type { Programs } from "../../src/host/programs.ts";
import type { ManagedJobs } from "../contract/host.ts";

const SERVICE = "com.chan-software-services.bumbo";
const SUPERVISOR = `${SERVICE}.supervisor`;

/** The labels of the jobs, by the files that describe them. */
const PLISTS: Record<string, string> = {
  [`/Library/LaunchDaemons/${SERVICE}.plist`]: SERVICE,
  [`/Library/Bumbo/${SUPERVISOR}.plist`]: SUPERVISOR,
};

/** A job that is loaded, with the process of it that runs. */
interface Job {
  process: number | undefined;
  /** How many more looks find it loaded, once it has been told to unload. */
  looks?: number;
}

export interface FakeLaunchd extends ManagedJobs {
  programs: Programs;
  /** Each command it was asked, in order. */
  asked: string[];
  /**
   * Has each `bootout` let go late: the first `unanswered` looks after it fail, it is loaded for
   * `looks` more, and then not free for `refusals`.
   */
  letGoLate(late: { unanswered?: number; looks?: number; refusals?: number }): void;
  /** What a job's process does as it starts, by the job. */
  starts: { service?: () => void; supervisor?: () => void };
  loaded(job: "service" | "supervisor"): boolean;
}

/** An exit as `programs()` rejects with it. */
const exited = (command: string, first: string, code: number, last: string) =>
  Object.assign(new Error(`${command} ${first} exited ${code}: ${last}`), { exitCode: code });

/**
 * launchd's system domain with neither of Bumbo's jobs loaded: `launchctl print` answers anybody,
 * and the rest answers `sudo -n /bin/launchctl` alone, as Bumbo's user may ask it.
 */
export function fakeLaunchd(): FakeLaunchd {
  const jobs = new Map<string, Job>();
  /** How many more times the domain refuses a job that it has let go of. */
  const refusals = new Map<string, number>();
  let late: Parameters<FakeLaunchd["letGoLate"]>[0] = {};
  /** How many more looks fail. */
  let unanswered = 0;
  let answers = true;
  let stops = true;
  let lastProcess = 100;

  const labelOf = (target: string | undefined) => {
    const label = target?.replace(/^system\//, "");
    if (label !== SERVICE && label !== SUPERVISOR) throw new Error(`launchd has no ${target}`);
    return label;
  };

  function print(target: string | undefined): string {
    const label = labelOf(target);
    if (!answers || unanswered > 0) {
      unanswered--;
      throw exited("launchctl", "print", 5, "Input/output error");
    }
    const job = jobs.get(label);
    if (job?.looks !== undefined && job.looks-- <= 0) jobs.delete(label);
    if (jobs.has(label)) return `${target} = {\n\tstate = running\n}\n`;
    const last = `Could not find service "${label}" in domain for system`;
    throw exited("launchctl", "print", 113, `Bad request.\n${last}`);
  }

  function asRoot(verb: string | undefined, args: string[]): string {
    const refused = (code: number, last: string) => exited("sudo", "-n", code, last);
    if (verb === "bootstrap" && args[0] === "system" && args.length === 2) {
      const label = PLISTS[args[1] as string];
      if (!label) throw new Error(`launchd was given ${args[1]}`);
      const left = refusals.get(label) ?? 0;
      if (jobs.has(label) || left > 0) {
        refusals.set(label, left - 1);
        throw refused(5, "Bootstrap failed: 5: Input/output error");
      }
      jobs.set(label, { process: ++lastProcess });
      fake.starts[label === SERVICE ? "service" : "supervisor"]?.();
      return "";
    }
    if (verb === "bootout" && args.length === 1) {
      const label = labelOf(args[0]);
      if (label === SERVICE && !stops) throw refused(1, "sudo: a password is required");
      const job = jobs.get(label);
      if (!job) throw refused(3, "Boot-out failed: 3: No such process");
      refusals.set(label, late.refusals ?? 0);
      unanswered = late.unanswered ?? 0;
      if (late.looks === undefined) {
        jobs.delete(label);
        return "";
      }
      job.process = undefined;
      job.looks = late.looks;
      throw refused(36, "Boot-out failed: 36: Operation now in progress");
    }
    if (verb === "kill" && args[0] === "SIGKILL" && args.length === 2) {
      const job = jobs.get(labelOf(args[1]));
      if (job?.process === undefined) throw refused(3, "Could not kill service: No such process");
      // `KeepAlive`: it is started again.
      job.process = ++lastProcess;
      return "";
    }
    throw new Error(`launchctl was asked to ${verb} ${args.join(" ")}`);
  }

  const fake: FakeLaunchd = {
    asked: [],
    starts: {},
    programs: {
      async run(command, args) {
        fake.asked.push([command, ...args].join(" "));
        if (command === "launchctl" && args[0] === "print") return print(args[1]);
        const [n, program, verb, ...rest] = args;
        if (command === "sudo" && n === "-n" && program === "/bin/launchctl") {
          return asRoot(verb, rest);
        }
        throw new Error(`${command} ${args.join(" ")} is nothing Bumbo's user may run`);
      },
      kill: () => {},
    },
    letGoLate(wanted) {
      late = wanted;
    },
    loaded: (job) => jobs.has(job === "service" ? SERVICE : SUPERVISOR),
    process: () => jobs.get(SERVICE)?.process,
    waitToRestart() {
      jobs.set(SERVICE, { process: undefined });
    },
    refuseStop() {
      stops = false;
    },
    fallSilent() {
      answers = false;
    },
    endSupervisor() {
      jobs.delete(SUPERVISOR);
    },
  };
  return fake;
}
