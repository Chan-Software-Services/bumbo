// The Linux adapter of the host port: x64, with the service under the user's own systemd.
import type { HostSystem } from "../port.ts";
import { ntpSynchronized } from "./clock.ts";
import { commandLinesUnder } from "./processes.ts";
import { serviceUnit, systemdService, userBus } from "./systemd.ts";

export function linuxHost(): HostSystem {
  return {
    nodeBuild: "linux-x64",
    opencodeArchive: "opencode-linux-x64.tar.gz",
    installFiles: ["deploy/bumbo.service"],
    // The journal does.
    stampsLog: true,
    service: (programs, { releases }) => systemdService(programs, releases),
    commandLinesUnder,
    clockConfirmed: ntpSynchronized,
    checks: () => [userBus(), serviceUnit()],
    // A server does not go to sleep by itself.
    keepAwake() {},
    // systemd ends every process of a unit with it, whichever group each is in.
    groups: () => ({ started() {}, ended() {}, endLeft() {} }),
  };
}
