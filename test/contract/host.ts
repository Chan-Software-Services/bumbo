// What every host adapter does: each adapter's own test file calls these with a way to make it.
import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it, onTestFinished } from "vitest";
import type { HostSystem, ServiceController } from "../../src/host/port.ts";

/** What a case does to a stand-in service manager, and sees of it, past the port. */
export interface ManagedJobs {
  /** The process of the service that runs, if one does: another one after each start. */
  process(): number | undefined;
  /** Leaves the service loaded with no process, as one that crashed is until its next start. */
  waitToRestart(): void;
  /** Has the manager refuse to stop the service from now on. */
  refuseStop(): void;
  /** Has the manager answer nothing from now on. */
  fallSilent(): void;
  /** The supervisor unit of the update to `tag` ends, its work done. */
  endSupervisor(tag: string): void;
}

export interface ServiceSubject {
  service: ServiceController;
  jobs: ManagedJobs;
}

const never = () => new AbortController().signal;

/** The service part, on a stand-in for the host's service manager whose service is stopped. */
export function serviceContract(name: string, make: () => ServiceSubject): void {
  describe(`the host contract, the service: ${name}`, () => {
    let service: ServiceController;
    let jobs: ManagedJobs;

    beforeEach(() => {
      ({ service, jobs } = make());
    });

    it("makes the service active by a start", async () => {
      expect(await service.active(never())).toBe(false);

      await service.start(never());

      expect(await service.active(never())).toBe(true);
      expect(jobs.process()).toBeDefined();
    });

    it("changes nothing by a start of an active service", async () => {
      await service.start(never());
      const process = jobs.process();

      await service.start(never());

      expect(await service.active(never())).toBe(true);
      expect(jobs.process()).toBe(process);
    });

    it("ends the service by a stop", async () => {
      await service.start(never());

      await service.stop(never());

      expect(await service.active(never())).toBe(false);
      expect(jobs.process()).toBeUndefined();
    });

    it("passes a stop of a stopped service", async () => {
      await service.stop(never());

      expect(await service.active(never())).toBe(false);
    });

    it("runs the service anew by a restart", async () => {
      await service.start(never());
      const process = jobs.process();

      await service.restart(never());

      expect(await service.active(never())).toBe(true);
      expect(jobs.process()).toBeDefined();
      expect(jobs.process()).not.toBe(process);
    });

    it("takes a service that is loaded and does not run for active", async () => {
      jobs.waitToRestart();

      expect(await service.active(never())).toBe(true);
    });

    it("rejects when the manager does not answer", async () => {
      jobs.fallSilent();

      await expect(service.active(never())).rejects.toThrow();
      await expect(service.start(never())).rejects.toThrow();
      await expect(service.unitLoaded("v0.3.0", never())).rejects.toThrow();
    });

    it("rejects a stop that the manager refuses, and the service is still active", async () => {
      await service.start(never());
      jobs.refuseStop();

      // An adapter may look for as long as it is given whether the service ends all the same.
      await expect(service.stop(AbortSignal.timeout(50))).rejects.toThrow();

      expect(await service.active(never())).toBe(true);
    });

    it("ends what runs by a kill", async () => {
      await service.start(never());

      await service.kill(never());

      expect(jobs.process()).toBeUndefined();
    });

    it("has a supervisor unit loaded from its start to its end, and starts it once", async () => {
      expect(await service.unitLoaded("v0.3.0", never())).toBe(false);

      await service.startUnit("v0.3.0", "v0.1.0", never());

      expect(await service.unitLoaded("v0.3.0", never())).toBe(true);
      await expect(service.startUnit("v0.3.0", "v0.1.0", never())).rejects.toThrow();
      expect(await service.unitLoaded("v0.3.0", never())).toBe(true);

      jobs.endSupervisor("v0.3.0");

      expect(await service.unitLoaded("v0.3.0", never())).toBe(false);
    });
  });
}

/** The process part, on real processes. */
export function processContract(name: string, host: Pick<HostSystem, "commandLinesUnder">): void {
  describe(`the host contract, the processes: ${name}`, () => {
    it("finds the command lines of a child and of a grandchild", async () => {
      // The child says when the grandchild, which sleeps too, is there. The grandchild's marker is
      // put together there, so that the child's own arguments do not hold it.
      const sleep = "setTimeout(() => {}, 60_000)";
      const starts = [
        `const { spawn } = require("node:child_process");`,
        `const child = spawn(process.execPath, ["-e", "${sleep}", "grand" + process.argv[1]]);`,
        `child.on("spawn", () => console.log("started"));`,
      ].join("\n");
      const child = spawn(process.execPath, ["-e", starts, "child-marker"], { detached: true });
      onTestFinished(() => {
        process.kill(-(child.pid as number), "SIGKILL");
      });
      await once(child.stdout, "data");

      const lines = host.commandLinesUnder(process.pid);

      expect(lines.filter((line) => line.includes("child-marker"))).toHaveLength(2);
      expect(lines.filter((line) => line.includes("grandchild-marker"))).toHaveLength(1);
    });

    it("throws when the process is not there", async () => {
      const child = spawn(process.execPath, ["-e", ""]);
      await once(child, "close");

      expect(() => host.commandLinesUnder(child.pid as number)).toThrow();
    });
  });
}

const CHECKOUT = join(import.meta.dirname, "..", "..");

/** The files of a release that only the install writes: `script` is the install's part for the host. */
export function installContract(name: string, host: HostSystem, script: string): void {
  describe(`the host contract, the install: ${name}`, () => {
    it("names what the install puts on the host out of the release's tree, all of it there", () => {
      const read = [
        ...readFileSync(join(CHECKOUT, script), "utf8").matchAll(/HEAD:["']?([^\s"')]+)/g),
      ].flatMap(([, path]) => (path?.startsWith("deploy/") ? [path] : []));

      expect(read).not.toEqual([]);
      const { installFiles } = host;
      expect(
        read.filter((path) => !installFiles.some((at) => path === at || path.startsWith(`${at}/`))),
      ).toEqual([]);
      expect(installFiles.filter((at) => !existsSync(join(CHECKOUT, at)))).toEqual([]);
    });
  });
}
