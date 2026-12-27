// The user's own systemd, which `bumbo.service` and the supervisor units of its updates run under.
import { join } from "node:path";
import type { Check, ServiceController } from "../port.ts";
import { type Programs, ran } from "../programs.ts";

const UNIT = "bumbo.service";

/** The supervisor unit of the update to `tag`, which systemd names with `.service` at its end. */
const unitOf = (tag: string) => `bumbo-update-${tag}`;

/**
 * This process's environment, with the address of the user's bus. Under `sudo -iu bumbo` there is
 * none in it, and `systemctl --user` needs one. Linger keeps the user's bus running at this address.
 */
function withBus(): NodeJS.ProcessEnv {
  const uid = process.getuid?.();
  return {
    ...process.env,
    XDG_RUNTIME_DIR: process.env.XDG_RUNTIME_DIR || `/run/user/${uid}`,
    DBUS_SESSION_BUS_ADDRESS:
      process.env.DBUS_SESSION_BUS_ADDRESS || `unix:path=/run/user/${uid}/bus`,
  };
}

/** The service and its supervisor units, each of which is run by a release in `releases`. */
export function systemdService(programs: Programs, releases: string): ServiceController {
  const run = (command: string, args: string[], signal: AbortSignal) =>
    programs.run(command, ["--user", ...args], { signal, env: withBus() });
  const systemctl = (signal: AbortSignal, ...args: string[]) => run("systemctl", args, signal);
  return {
    async active(signal) {
      // `show` fails when systemd cannot be asked, where `is-active` would say "not active".
      const state = (await systemctl(signal, "show", "-p", "ActiveState", "--value", UNIT)).trim();
      if (state === "") throw new Error(`systemd did not say what state ${UNIT} is in`);
      // A unit that is starting or stopping still runs, or is about to.
      return state !== "inactive" && state !== "failed";
    },
    async start(signal) {
      await systemctl(signal, "start", UNIT);
    },
    async stop(signal) {
      await systemctl(signal, "stop", UNIT);
    },
    async restart(signal) {
      await systemctl(signal, "restart", UNIT);
    },
    async kill(signal) {
      await systemctl(signal, "kill", "--signal=SIGKILL", UNIT);
    },
    async unitLoaded(tag, signal) {
      const unit = unitOf(tag);
      const state = (await systemctl(signal, "show", "-p", "LoadState", "--value", unit)).trim();
      if (state === "") throw new Error(`systemd did not say whether ${unit} is loaded`);
      // True of a unit waiting out its `RestartSec` too; `--collect` unloads one that has ended.
      return state === "loaded";
    },
    async startUnit(tag, from, signal) {
      // The release the update began on runs it, by its own directory: `current` moves under it.
      const supervise = [join(releases, from, "bin/bumbo"), "supervise", tag];
      const restarted = ["-p", "Restart=on-failure", "-p", "RestartSec=10"];
      const unit = [`--unit=${unitOf(tag)}`, "--collect"];
      await run("systemd-run", [...unit, ...restarted, ...supervise], signal);
    },
    // `--collect` unloads the unit when its process exits 0.
    async ended() {},
  };
}

/** The bus of the user's own systemd, which the service is started, stopped and updated through. */
export function userBus(): Check {
  return {
    passed: "The user bus answers",
    failed: "The user bus does not answer",
    fault: ran("systemctl", ["--user", "show-environment"], { env: withBus() }).fault,
  };
}

/**
 * The service's unit. How the service is right now is said and is never a fault: one that cannot
 * start is left to its unit's restarts, and is not running while it is installed or updated.
 */
export function serviceUnit(): Check {
  const asked = ["--user", "show", UNIT, "-p", "LoadState,UnitFileState,ActiveState,SubState"];
  const { stdout, fault } = ran("systemctl", asked, { env: withBus() });
  if (fault) return { passed: "", failed: `${UNIT} could not be asked about`, fault };
  const is = Object.fromEntries(stdout.split("\n").map((line) => line.split("=", 2)));
  if (is.LoadState !== "loaded") {
    return { passed: "", failed: `${UNIT} is not loaded`, fault: is.LoadState || "no answer" };
  }
  return {
    passed: `${UNIT} is loaded and enabled (${is.ActiveState}, ${is.SubState})`,
    failed: `${UNIT} is not enabled`,
    fault: is.UnitFileState === "enabled" ? undefined : is.UnitFileState || "no answer",
  };
}
