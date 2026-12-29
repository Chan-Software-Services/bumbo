import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, readlinkSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { beforeEach, describe, expect, it, onTestFinished } from "vitest";
import { main } from "../../src/cli/main.ts";
import type { Paths } from "../../src/cli/paths.ts";
import { launchdGroups } from "../../src/host/macos/groups.ts";
import { macosHost } from "../../src/host/macos/macos.ts";
import type { ServiceController } from "../../src/host/port.ts";
import { supervise } from "../../src/updater/supervisor.ts";
import { type FakeLaunchd, fakeLaunchd } from "../support/fake-launchd.ts";
import { type FakeGitHub, fakeGitHub, REPO } from "../support/github.ts";
import {
  type FakeHost,
  FROM,
  fakeHost,
  installed,
  Killed,
  links,
  made,
  type ReleaseRepo,
  releaseRepo,
  TAG,
  updateOf,
  writeSelfCheck,
} from "../support/updater.ts";

let repo: ReleaseRepo;
let github: FakeGitHub;
let paths: Paths;
let fake: FakeHost;
let launchd: FakeLaunchd;
/** How the supervisor's job ended each of its runs, and by which release each was. */
let runs: { ended: "killed" | "done"; by: string }[];

/** `service`, whose calls keep the fake clock still while they are at work. */
function counted(service: ServiceController): ServiceController {
  const during =
    <A extends unknown[], T>(call: (...args: A) => Promise<T>) =>
    async (...args: A) => {
      fake.working++;
      try {
        return await call(...args);
      } finally {
        fake.working--;
      }
    };
  return {
    active: during(service.active),
    start: during(service.start),
    stop: during(service.stop),
    restart: during(service.restart),
    kill: during(service.kill),
    unitLoaded: during(service.unitLoaded),
    startUnit: during(service.startUnit),
    ended: during(service.ended),
  };
}

/** The supervisor's job: `KeepAlive` starts it again until it is unloaded. */
async function job(service: ServiceController): Promise<void> {
  while (launchd.loaded("supervisor")) {
    const by = basename(readlinkSync(paths.supervisor));
    try {
      await supervise(undefined, paths, { ...fake.host, service });
      await service.ended(new AbortController().signal);
      runs.push({ ended: "done", by });
    } catch (error) {
      if (!(error instanceof Killed)) throw error;
      fake.killAt = undefined;
      runs.push({ ended: "killed", by });
    }
  }
}

/** `bumbo update <TAG>` on the stand-in launchd, to its end and the end of the supervisor's job. */
async function updated() {
  const out: string[] = [];
  const err: string[] = [];
  const supervisor = counted(macosHost("arm64", true).service(launchd.programs, paths));
  let supervised: Promise<void> | undefined;
  launchd.starts.supervisor = () => {
    supervised = job(supervisor);
    supervised.catch(() => {});
  };
  let ended = false;
  const command = main(["update", TAG], {
    root: paths.root,
    out: (line) => out.push(line),
    err: (line) => err.push(line),
    clock: fake.clock,
    github: github.url,
    host: { ...macosHost("arm64", false), checks: () => [] },
    // Typed at a terminal, so launchd has not started this one.
    service: counted(macosHost("arm64", false).service(launchd.programs, paths)),
  }).finally(() => {
    ended = true;
  });
  while (!ended) {
    await new Promise((resolve) => setImmediate(resolve));
    // GitHub is asked before the supervisor starts, and takes no time by the fake clock.
    if (!ended && supervised && fake.working === 0) await fake.clock.advance(1000);
  }
  const code = await command;
  await supervised;
  return { code, out, err };
}

beforeEach(async () => {
  repo = releaseRepo();
  github = await fakeGitHub();
  github.publish(FROM, "a1".repeat(20));
  github.publish(TAG, repo.commits[TAG]);
  paths = installed();
  mkdirSync(join(paths.home, "settings"));
  writeFileSync(join(paths.home, "settings/bumbo.json"), JSON.stringify({ releaseRepo: REPO }));
  fake = fakeHost(paths, repo);
  launchd = fakeLaunchd();
  runs = [];
  // The service runs, as it does before an update.
  await macosHost("arm64").service(launchd.programs, paths).start(new AbortController().signal);
  launchd.starts.service = () => fake.engine();
});

describe("an update on a Mac", { timeout: 60_000 }, () => {
  it("is made by `bumbo update`, and leaves the service loaded and the supervisor not", async () => {
    const { code, out, err } = await updated();

    expect(err).toEqual([]);
    expect(code).toBe(0);
    expect(out).toContain("the supervisor is started");
    expect(out.at(-1)).toBe(`the update to ${TAG} is made`);
    expect(updateOf(paths)).toMatchObject({ state: "checked", step: "4", reason: null, runs: 1 });
    expect(links(paths)).toEqual({ current: TAG, previous: FROM });
    expect(runs).toEqual([{ ended: "done", by: FROM }]);
    expect(launchd.loaded("service")).toBe(true);
    expect(launchd.loaded("supervisor")).toBe(false);
  });

  it("whose release does not run is rolled back, with the service on the old one", async () => {
    fake.engine = () => {
      if (links(paths).current === TAG) writeSelfCheck(paths, { model: false, probe: "skipped" });
    };

    const { code } = await updated();

    expect(code).toBe(1);
    expect(updateOf(paths)).toMatchObject({ state: "failed", step: "5-end" });
    expect(updateOf(paths).reason).toMatch(/^step 4: /);
    expect(links(paths)).toEqual({ current: FROM, previous: undefined });
    expect(runs).toEqual([{ ended: "done", by: FROM }]);
    expect(launchd.loaded("service")).toBe(true);
    expect(launchd.loaded("supervisor")).toBe(false);
  });

  it.each(["step 2, try 1", "step 3-switch is made", "step 4, waiting"])(
    "whose supervisor is killed at `%s` is made by the next start of its job",
    async (line) => {
      fake.killAt = (logged) => logged.startsWith(line);

      const { code } = await updated();

      expect(code).toBe(0);
      expect(updateOf(paths)).toMatchObject({ state: "checked", step: "4", runs: 2 });
      expect(links(paths)).toEqual({ current: TAG, previous: FROM });
      // The release that the update began on makes it, though `current` has moved.
      expect(runs).toEqual([
        { ended: "killed", by: FROM },
        { ended: "done", by: FROM },
      ]);
      expect(launchd.loaded("service")).toBe(true);
      expect(launchd.loaded("supervisor")).toBe(false);
    },
  );

  /** A process in a group of its own, which the engine has started and recorded. */
  function turn() {
    const child = spawn("sleep", ["60"], { detached: true, stdio: "ignore" });
    const pid = child.pid as number;
    const gone = once(child, "exit");
    onTestFinished(() => {
      child.kill("SIGKILL");
    });
    launchdGroups(paths.groups.run, true).started(pid);
    const alive = () => {
      try {
        return process.kill(pid, 0);
      } catch {
        return false;
      }
    };
    return { alive, gone };
  }

  it("ends what the stopped engine left in groups of their own before the next step", async () => {
    const { alive, gone } = turn();
    const seen: Record<string, boolean> = {};
    fake.when.clone = () => {
      seen.clone = alive();
    };
    fake.when.copy = () => {
      seen.copy = alive();
    };

    await updated();

    expect(made(fake)).toEqual(["clone", "install", "opencode", "copy"]);
    // The engine worked on until the stop, and the copy is the step after it.
    expect(seen).toEqual({ clone: true, copy: false });
    await gone;
  });

  it("ends them before the database is put back too, when a look at the stop fails", async () => {
    let left: ReturnType<typeof turn> | undefined;
    fake.engine = () => {
      if (links(paths).current !== TAG) return;
      writeSelfCheck(paths, { model: false, probe: "skipped" });
      left = turn();
      launchd.letGoLate({ unanswered: 1 });
    };
    const seen: boolean[] = [];
    fake.when.copy = () => {
      if (left) seen.push(left.alive());
    };

    await updated();

    expect(updateOf(paths)).toMatchObject({ state: "failed", step: "5-end", db: "restored" });
    expect(seen).toEqual([false]);
    await left?.gone;
  });
});
