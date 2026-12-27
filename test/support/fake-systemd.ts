import type { Programs } from "../../src/host/programs.ts";
import type { ManagedJobs } from "../contract/host.ts";

/** A unit that is loaded: what systemd says it is in, and the process of it that runs. */
interface Unit {
  state: "active" | "activating" | "inactive";
  process: number | undefined;
}

const SERVICE = "bumbo.service";

/** An exit as `programs()` rejects with it. */
const exited = (command: string, first: string, code: number, last: string) =>
  Object.assign(new Error(`${command} ${first} exited ${code}: ${last}`), { exitCode: code });

/**
 * A user's systemd that holds `bumbo.service`, stopped: `systemctl` and `systemd-run` answer as the
 * real ones do, and need the user's bus in their environment as they do.
 */
export function fakeSystemd(): ManagedJobs & { programs: Programs } {
  const units = new Map<string, Unit>([[SERVICE, { state: "inactive", process: undefined }]]);
  const refused = new Set<string>();
  let answers = true;
  let lastProcess = 100;

  const named = (unit: string) => (unit.endsWith(".service") ? unit : `${unit}.service`);
  const start = (unit: Unit) => {
    if (unit.process === undefined) unit.process = ++lastProcess;
    unit.state = "active";
  };
  const stop = (unit: Unit) => {
    unit.state = "inactive";
    unit.process = undefined;
  };

  function systemctl(verb: string, args: string[]): string {
    const name = named(args.at(-1) as string);
    const unit = units.get(name);
    if (verb === "show") {
      const [flag, property, value] = args;
      if (flag !== "-p" || value !== "--value") throw new Error(`systemctl show ${args.join(" ")}`);
      if (property === "ActiveState") return `${unit?.state ?? "inactive"}\n`;
      if (property === "LoadState") return `${unit ? "loaded" : "not-found"}\n`;
      throw new Error(`systemctl was asked for ${property}`);
    }
    if (!unit) throw exited("systemctl", "--user", 5, `Unit ${name} not loaded.`);
    if (refused.has(verb)) {
      throw exited("systemctl", "--user", 1, `Failed to ${verb} ${name}: Access denied`);
    }
    if (verb === "start") start(unit);
    else if (verb === "stop") stop(unit);
    else if (verb === "restart") {
      stop(unit);
      start(unit);
    } else if (verb === "kill" && args[0] === "--signal=SIGKILL") {
      // `Restart=on-failure`: it waits out its `RestartSec`.
      if (unit.process !== undefined) unit.state = "activating";
      unit.process = undefined;
    } else throw new Error(`systemctl was asked to ${verb} ${args.join(" ")}`);
    return "";
  }

  function systemdRun(args: string[]): string {
    const name = named(args.find((arg) => arg.startsWith("--unit="))?.slice(7) ?? "run-1");
    if (units.has(name)) {
      const why = "was already loaded or has a fragment file.";
      const last = `Failed to start transient service unit: Unit ${name} ${why}`;
      throw exited("systemd-run", "--user", 1, last);
    }
    const unit: Unit = { state: "inactive", process: undefined };
    start(unit);
    units.set(name, unit);
    return "";
  }

  return {
    programs: {
      async run(command, [user, ...args], { env = process.env }) {
        if (user !== "--user") throw new Error(`${command} was not asked of the user's systemd`);
        const bus = env.XDG_RUNTIME_DIR && env.DBUS_SESSION_BUS_ADDRESS;
        if (!answers || !bus) {
          throw exited(command, user, 1, "Failed to connect to user scope bus: No medium found");
        }
        if (command === "systemctl") return systemctl(args[0] as string, args.slice(1));
        if (command === "systemd-run") return systemdRun(args);
        throw new Error(`${command} is no program of systemd's`);
      },
      kill: () => {},
    },
    process: () => units.get(SERVICE)?.process,
    waitToRestart() {
      units.set(SERVICE, { state: "activating", process: undefined });
    },
    refuseStop() {
      refused.add("stop");
    },
    fallSilent() {
      answers = false;
    },
    endSupervisor(tag) {
      // `--collect`: it is unloaded once it has ended.
      units.delete(named(`bumbo-update-${tag}`));
    },
  };
}
