import { chmodSync, readdirSync, writeFileSync } from "node:fs";
import { userInfo } from "node:os";
import { delimiter, join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { pathsOf } from "../../src/cli/paths.ts";
import { linuxHost } from "../../src/host/linux/linux.ts";
import { installContract, processContract, serviceContract } from "../contract/host.ts";
import { fakeSystemd } from "../support/fake-systemd.ts";
import { emptyDir } from "../support/home.ts";

const PATHS = pathsOf("/home/bumbo");
const RUNTIME = `/run/user/${userInfo().uid}`;
const OWN_BUS = {
  XDG_RUNTIME_DIR: RUNTIME,
  DBUS_SESSION_BUS_ADDRESS: `unix:path=${RUNTIME}/bus`,
};
const MADE_UP_BUS = {
  XDG_RUNTIME_DIR: "/made/up/runtime",
  DBUS_SESSION_BUS_ADDRESS: "unix:path=/made/up/bus",
};

const never = () => new AbortController().signal;

afterEach(() => {
  vi.unstubAllEnvs();
});

serviceContract("Linux", () => {
  const { programs, ...jobs } = fakeSystemd();
  return { service: linuxHost().service(programs, PATHS), jobs };
});

processContract("Linux", linuxHost());

installContract("Linux", linuxHost(), "deploy/host/linux.sh");

/** The controller over made-up programs, which answer with `says` and record what they are asked. */
function controller(says: (command: string, args: string[]) => string = () => "") {
  const asked: string[][] = [];
  const environments: (NodeJS.ProcessEnv | undefined)[] = [];
  const service = linuxHost().service(
    {
      run: async (command, args, { env }) => {
        asked.push([command, ...args]);
        environments.push(env);
        return says(command, args);
      },
      kill: () => {},
    },
    PATHS,
  );
  return { service, asked, environments };
}

describe("the service's controller", () => {
  it("kills the unit's processes with SIGKILL, as the user's systemd has it", async () => {
    const { service, asked } = controller();

    await service.kill(never());

    expect(asked).toEqual([["systemctl", "--user", "kill", "--signal=SIGKILL", "bumbo.service"]]);
  });

  it("starts an update's supervisor unit from the release the update began on", async () => {
    const { service, asked } = controller();

    await service.startUnit("v0.3.0", "v0.1.0", never());

    expect(asked).toEqual([
      [
        "systemd-run",
        "--user",
        "--unit=bumbo-update-v0.3.0",
        "--collect",
        "-p",
        "Restart=on-failure",
        "-p",
        "RestartSec=10",
        "/home/bumbo/app/releases/v0.1.0/bin/bumbo",
        "supervise",
        "v0.3.0",
      ],
    ]);
  });

  it("takes a supervisor unit for loaded when systemd says so", async () => {
    const { service, asked } = controller(() => "loaded\n");

    expect(await service.unitLoaded("v0.3.0", never())).toBe(true);
    expect(asked).toEqual([
      ["systemctl", "--user", "show", "-p", "LoadState", "--value", "bumbo-update-v0.3.0"],
    ]);
  });

  it.each(["not-found", "masked", "error"])(
    "takes a supervisor unit that systemd says is %s for not loaded",
    async (state) => {
      const { service } = controller(() => `${state}\n`);

      expect(await service.unitLoaded("v0.3.0", never())).toBe(false);
    },
  );

  it("does not guess at a supervisor unit when systemd says nothing of it", async () => {
    const { service } = controller(() => "\n");

    await expect(service.unitLoaded("v0.3.0", never())).rejects.toThrow(
      "systemd did not say whether bumbo-update-v0.3.0 is loaded",
    );
  });

  it("asks nothing of systemd when a supervisor has done its work", async () => {
    const { service, asked } = controller();

    await service.ended(never());

    expect(asked).toEqual([]);
  });
});

describe("the process groups of a job", () => {
  it("are not recorded, as systemd ends each with its unit", () => {
    const dir = emptyDir();
    const groups = linuxHost().groups(join(dir, "groups"));

    groups.started(process.pid);
    groups.endLeft();
    groups.ended(process.pid);

    expect(readdirSync(dir)).toEqual([]);
  });
});

describe("the user's bus", () => {
  it.each([
    ["is where linger keeps it when none is set", undefined, OWN_BUS],
    ["is where linger keeps it when it is set to nothing", "", OWN_BUS],
    ["is the one that is set", MADE_UP_BUS, MADE_UP_BUS],
  ])("%s, for systemctl and for systemd-run", async (_, set, bus) => {
    for (const name of ["XDG_RUNTIME_DIR", "DBUS_SESSION_BUS_ADDRESS"] as const) {
      vi.stubEnv(name, typeof set === "object" ? set[name] : set);
    }
    vi.stubEnv("PATH", "/made/up/bin");
    const { service, asked, environments } = controller();

    await service.start(never());
    await service.startUnit("v0.3.0", "v0.1.0", never());

    expect(asked.map(([command]) => command)).toEqual(["systemctl", "systemd-run"]);
    const wanted = expect.objectContaining({ ...bus, PATH: "/made/up/bin" });
    expect(environments).toEqual([wanted, wanted]);
  });

  it("is what the checks of `bumbo doctor` ask systemd on", () => {
    // It fails when it is not told of the bus, and its fault is then the check's.
    const bin = emptyDir();
    const on = `[ "$XDG_RUNTIME_DIR $DBUS_SESSION_BUS_ADDRESS" = "${RUNTIME} ${OWN_BUS.DBUS_SESSION_BUS_ADDRESS}" ]`;
    const properties = "LoadState=loaded\\nUnitFileState=enabled\\nActiveState=active\\n";
    const lines = ["#!/usr/bin/env bash", `${on} || exit 1`, `printf "${properties}"`, ""];
    writeFileSync(join(bin, "systemctl"), lines.join("\n"));
    chmodSync(join(bin, "systemctl"), 0o755);
    vi.stubEnv("XDG_RUNTIME_DIR", undefined);
    vi.stubEnv("DBUS_SESSION_BUS_ADDRESS", undefined);
    vi.stubEnv("PATH", `${bin}${delimiter}${process.env.PATH}`);

    const checks = linuxHost().checks(PATHS);

    expect(checks.map(({ fault }) => fault)).toEqual([undefined, undefined]);
  });
});
