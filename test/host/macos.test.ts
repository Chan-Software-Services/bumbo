import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { delimiter, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { type Paths, pathsOf } from "../../src/cli/paths.ts";
import { sntpConfirmed } from "../../src/host/macos/clock.ts";
import { launchdGroups } from "../../src/host/macos/groups.ts";
import { jobsInPlace } from "../../src/host/macos/launchd.ts";
import { macosHost } from "../../src/host/macos/macos.ts";
import { caffeinate } from "../../src/host/macos/processes.ts";
import { installContract, processContract, serviceContract } from "../contract/host.ts";
import { type FakeLaunchd, fakeLaunchd } from "../support/fake-launchd.ts";
import { emptyDir } from "../support/home.ts";

const PRINT = "launchctl print system/com.chan-software-services.bumbo";
const PRINT_SUPERVISOR = "launchctl print system/com.chan-software-services.bumbo.supervisor";
// Letter for letter as the rule that lets Bumbo's user run them has them.
const START =
  "sudo -n /bin/launchctl bootstrap system /Library/LaunchDaemons/com.chan-software-services.bumbo.plist";
const STOP = "sudo -n /bin/launchctl bootout system/com.chan-software-services.bumbo";
const KILL = "sudo -n /bin/launchctl kill SIGKILL system/com.chan-software-services.bumbo";
const START_SUPERVISOR =
  "sudo -n /bin/launchctl bootstrap system /Library/Bumbo/com.chan-software-services.bumbo.supervisor.plist";
const STOP_SUPERVISOR =
  "sudo -n /bin/launchctl bootout system/com.chan-software-services.bumbo.supervisor";

const never = () => new AbortController().signal;

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

/** A root whose `app` directory is there, as the install leaves it. */
function madePaths(): Paths {
  const paths = pathsOf(emptyDir());
  mkdirSync(paths.releases, { recursive: true });
  return paths;
}

serviceContract("macOS", () => {
  const { programs, ...jobs } = fakeLaunchd();
  return { service: macosHost("arm64").service(programs, madePaths()), jobs };
});

processContract("macOS", macosHost("arm64"));

installContract("macOS", macosHost("arm64"), "deploy/host/darwin.sh");

/** A program of that name in a new directory, which runs `lines` of a shell script. */
function standIn(name: string, ...lines: string[]): string {
  const bin = emptyDir();
  writeFileSync(join(bin, name), ["#!/bin/sh", ...lines, ""].join("\n"));
  chmodSync(join(bin, name), 0o755);
  return bin;
}

describe("the service's controller", () => {
  let launchd: FakeLaunchd;
  let paths: Paths;
  const service = (managed = true) => macosHost("arm64", managed).service(launchd.programs, paths);

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    launchd = fakeLaunchd();
    paths = madePaths();
  });

  /** Lets the time that `work` waits for pass, and says how much did. */
  async function timed(work: Promise<unknown>): Promise<number> {
    let done = false;
    const settled = work.then(
      () => {
        done = true;
      },
      () => {
        done = true;
      },
    );
    let ms = 0;
    for (;;) {
      await vi.advanceTimersByTimeAsync(0);
      if (done || ms > 60_000) break;
      await vi.advanceTimersByTimeAsync(100);
      ms += 100;
    }
    await settled;
    return ms;
  }

  it("starts and stops the service by the exact commands", async () => {
    await service().start(never());
    await timed(service().stop(never()));

    expect(launchd.asked).toEqual([PRINT, START, PRINT, STOP, PRINT]);
  });

  it("asks only once whether the service is loaded when there is nothing to do", async () => {
    await service().stop(never());
    expect(launchd.asked).toEqual([PRINT]);

    launchd.waitToRestart();
    await service().start(never());
    expect(launchd.asked).toEqual([PRINT, PRINT]);
  });

  it("rejects a look that launchd answers with another exit than 0 and 113", async () => {
    launchd.fallSilent();

    await expect(service().active(never())).rejects.toThrow(
      "launchd did not answer: launchctl print exited 5: Input/output error",
    );
    await expect(service().unitLoaded("v0.3.0", never())).rejects.toThrow("launchd did not answer");
  });

  it("looks every 500 ms until a stopped service has let go", async () => {
    await service().start(never());
    launchd.letGoLate({ looks: 3 });

    expect(await timed(service().stop(never()))).toBe(2000);
    expect(launchd.loaded("service")).toBe(false);
  });

  it("rejects with what the stop said when the wait ends first", async () => {
    await service().start(never());
    launchd.letGoLate({ looks: 1000 });
    const waits = new AbortController();
    setTimeout(() => waits.abort(), 3200);

    const stop = service().stop(waits.signal);
    const refused = expect(stop).rejects.toThrow("Boot-out failed: 36: Operation now in progress");

    expect(await timed(stop)).toBe(3200);
    await refused;
  });

  it("rejects a stop that sudo refuses at once, with what sudo said", async () => {
    await service().start(never());
    launchd.refuseStop();

    const stop = service().stop(never());
    const refused = expect(stop).rejects.toThrow("sudo: a password is required");

    expect(await timed(stop)).toBe(0);
    await refused;
    expect(launchd.loaded("service")).toBe(true);
  });

  it("tries a start three times, a second apart, while launchd lets go of the job", async () => {
    await service().start(never());
    launchd.letGoLate({ refusals: 2 });

    expect(await timed(service().restart(never()))).toBe(2500);

    expect(launchd.loaded("service")).toBe(true);
    expect(launchd.asked.slice(2)).toEqual([PRINT, STOP, PRINT, PRINT, START, START, START]);
  });

  it("rejects a start that launchd refuses three times", async () => {
    await service().start(never());
    launchd.letGoLate({ refusals: 3 });
    await timed(service().stop(never()));

    const start = service().start(never());
    const refused = expect(start).rejects.toThrow("Bootstrap failed: 5: Input/output error");
    await timed(start);
    await refused;
    expect(launchd.asked.filter((command) => command === START)).toHaveLength(4);
  });

  it("kills the service and then unloads it", async () => {
    await service().start(never());

    await timed(service().kill(never()));

    expect(launchd.asked.slice(2)).toEqual([KILL, STOP, PRINT]);
    expect(launchd.loaded("service")).toBe(false);
  });

  it("unloads a service that has no process to kill", async () => {
    launchd.waitToRestart();

    await timed(service().kill(never()));

    expect(launchd.asked).toEqual([KILL, STOP, PRINT]);
    expect(launchd.loaded("service")).toBe(false);
  });

  it("rejects a kill whose job is still loaded after 10 seconds", async () => {
    await service().start(never());
    launchd.refuseStop();

    const kill = service().kill(never());
    const refused = expect(kill).rejects.toThrow(
      "the service is still loaded after it was killed: sudo -n exited 1: sudo: a password is required",
    );
    expect(await timed(kill)).toBe(10_000);
    await refused;
  });

  it("starts the supervisor from the release the update began on", async () => {
    symlinkSync(join(paths.releases, "v0.0.9"), paths.supervisor);
    let ran: string | undefined;
    launchd.starts.supervisor = () => {
      ran = readlinkSync(paths.supervisor);
    };

    await service().startUnit("v0.3.0", "v0.1.0", never());

    expect(launchd.asked).toEqual([PRINT_SUPERVISOR, START_SUPERVISOR]);
    expect(ran).toBe(join(paths.releases, "v0.1.0"));
  });

  it("leaves a loaded supervisor and its release as they are", async () => {
    await service().startUnit("v0.3.0", "v0.1.0", never());

    await expect(service().startUnit("v0.4.0", "v0.2.0", never())).rejects.toThrow(
      "the supervisor is loaded already",
    );

    expect(readlinkSync(paths.supervisor)).toBe(join(paths.releases, "v0.1.0"));
    expect(await service().unitLoaded("v0.4.0", never())).toBe(true);
  });

  it("unloads the supervisor that has done its work, and only as that job", async () => {
    await service().startUnit("v0.3.0", "v0.1.0", never());
    launchd.asked.length = 0;

    await service(false).ended(never());
    expect(launchd.asked).toEqual([]);

    await service().ended(never());
    expect(launchd.asked).toEqual([STOP_SUPERVISOR]);
  });
});

/** Whether the process runs: one that was killed and that nobody waited for does not. */
function runs(pid: number): boolean {
  const { stdout } = spawnSync("/bin/ps", ["-o", "stat=", "-p", String(pid)], { encoding: "utf8" });
  return stdout.trim() !== "" && !stdout.trim().startsWith("Z");
}

describe("the process groups of a job", () => {
  /** A process that leads a group, with a child in it. Both sleep. */
  async function group(): Promise<{ leader: ChildProcess; pid: number; child: number }> {
    const leader = spawn("/bin/sh", ["-c", "sleep 60 & echo $!; wait"], { detached: true });
    const pid = leader.pid as number;
    onTestFinished(() => {
      try {
        process.kill(-pid, "SIGKILL");
      } catch {
        // The test ended it.
      }
    });
    const [said] = await once(leader.stdout, "data");
    return { leader, pid, child: Number(String(said)) };
  }

  const groupsDir = () => join(emptyDir(), "made/groups");

  it("are ended at the job's next start when it was killed, and no file is left", async () => {
    const dir = groupsDir();
    const { pid, child } = await group();
    launchdGroups(dir, true).started(pid);
    expect(readdirSync(dir)).toEqual([String(pid)]);

    launchdGroups(dir, true).endLeft();

    await vi.waitFor(() => expect([runs(pid), runs(child)]).toEqual([false, false]));
    expect(readdirSync(dir)).toEqual([]);
  });

  it("are ended when only a child of the group is left", async () => {
    const dir = groupsDir();
    const { leader, pid, child } = await group();
    launchdGroups(dir, true).started(pid);
    leader.kill("SIGKILL");
    await once(leader, "exit");
    expect(runs(child)).toBe(true);

    launchdGroups(dir, true).endLeft();

    await vi.waitFor(() => expect(runs(child)).toBe(false));
    expect(readdirSync(dir)).toEqual([]);
  });

  it("are left alone when the leader is another process of that id", async () => {
    const dir = groupsDir();
    const { pid, child } = await group();
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, String(pid)), "Thu Jan  1 00:00:00 2026");

    launchdGroups(dir, true).endLeft();

    expect([runs(pid), runs(child)]).toEqual([true, true]);
    expect(readdirSync(dir)).toEqual([]);
  });

  it("are kept for the next start when `ps` does not say when their leader started", async () => {
    const dir = groupsDir();
    const { pid, child } = await group();
    launchdGroups(dir, true).started(pid);

    launchdGroups(dir, true, join(standIn("ps", "echo broken >&2", "exit 2"), "ps")).endLeft();

    expect([runs(pid), runs(child)]).toEqual([true, true]);
    expect(readdirSync(dir)).toEqual([String(pid)]);
  });

  it("are the same in another time zone and another language", async () => {
    const dir = groupsDir();
    const { pid } = await group();
    vi.stubEnv("TZ", "America/Vancouver");
    launchdGroups(dir, true).started(pid);
    vi.stubEnv("TZ", "Asia/Tokyo");
    vi.stubEnv("LC_ALL", "fr_FR.UTF-8");

    launchdGroups(dir, true).endLeft();

    await vi.waitFor(() => expect(runs(pid)).toBe(false));
  });

  it("pass over one that may not be killed", async () => {
    const dir = groupsDir();
    const [first, second] = [await group(), await group()];
    const groups = launchdGroups(dir, true);
    for (const { pid } of [first, second]) groups.started(pid);
    const kill = process.kill.bind(process);
    vi.spyOn(process, "kill").mockImplementation((pid, signal) => {
      if (pid === -first.pid) throw Object.assign(new Error("kill EPERM"), { code: "EPERM" });
      return kill(pid, signal);
    });
    onTestFinished(() => {
      vi.restoreAllMocks();
    });

    groups.endLeft();

    await vi.waitFor(() => expect(runs(second.pid)).toBe(false));
    expect(runs(first.pid)).toBe(true);
    expect(readdirSync(dir)).toEqual([]);
  });

  it("are forgotten once they have ended", async () => {
    const dir = groupsDir();
    const { pid } = await group();
    const groups = launchdGroups(dir, true);
    groups.started(pid);

    groups.ended(pid);

    expect(readdirSync(dir)).toEqual([]);
    expect(runs(pid)).toBe(true);
  });

  it("end nothing where none was recorded, and fail nothing where none can be", async () => {
    const file = join(emptyDir(), "a-file");
    writeFileSync(file, "");
    const groups = launchdGroups(join(file, "groups"), true);

    groups.started(process.pid);
    groups.endLeft();
    groups.ended(process.pid);

    expect(readFileSync(file, "utf8")).toBe("");
  });

  it("are the job's alone: a command beside it records and ends nothing", async () => {
    const dir = groupsDir();
    const { pid, child } = await group();
    launchdGroups(dir, true).started(pid);
    const beside = launchdGroups(dir, false);

    beside.started(process.pid);
    beside.endLeft();

    expect(readdirSync(dir)).toEqual([String(pid)]);
    expect([runs(pid), runs(child)]).toEqual([true, true]);
  });

  it.each([
    ["launchd", 1, true],
    ["a shell", 4242, false],
  ])("are recorded by a process that %s started: %s, %s", async (_by, ppid, records) => {
    const dir = groupsDir();
    const { pid } = await group();
    const parent = vi.spyOn(process, "ppid", "get").mockReturnValue(ppid);
    onTestFinished(() => {
      parent.mockRestore();
    });

    macosHost("arm64").groups(dir).started(pid);

    expect(existsSync(join(dir, String(pid)))).toBe(records);
  });

  it.each(["stop", "kill"] as const)(
    "of the service are gone before a %s of it returns, from whichever process",
    async (word) => {
      const launchd = fakeLaunchd();
      const paths = madePaths();
      const service = macosHost("arm64", false).service(launchd.programs, paths);
      await service.start(never());
      const { pid, child } = await group();
      launchdGroups(paths.groups.run, true).started(pid);

      await service[word](never());

      expect([runs(pid), runs(child)]).toEqual([false, false]);
      expect(readdirSync(paths.groups.run)).toEqual([]);
    },
  );
});

describe("the clock", () => {
  const says = (...lines: string[]) => sntpConfirmed(join(standIn("sntp", ...lines), "sntp"));

  it("is asked of Apple's time server", async () => {
    expect(
      await says('[ "$*" = "time.apple.com" ] && echo "+0.012345 +/- 0.01 time.apple.com"'),
    ).toBe(true);
  });

  it.each([
    ["+0.004213 +/- 0.016 time.apple.com 192.0.2.1", true],
    ["-1.914213 +/- 0.016 time.apple.com 192.0.2.1", true],
    ["+2.004213 +/- 0.016 time.apple.com 192.0.2.1", false],
    ["-86400.120000 +/- 0.016 time.apple.com 192.0.2.1", false],
    ["sntp: no answer from time-1.example", false],
    ["", false],
  ])("that sntp says is at `%s` is confirmed: %s", async (said, confirmed) => {
    expect(await says(`echo '${said}'`)).toBe(confirmed);
  });

  it("is not confirmed by an sntp that fails, or is not there", async () => {
    expect(await says("echo '+0.004213 +/- 0.016 time.apple.com'", "exit 1")).toBe(false);
    expect(await sntpConfirmed(join(emptyDir(), "sntp"))).toBe(false);
  });

  it("is not confirmed when there is no answer in 4 seconds", async () => {
    const from = performance.now();

    expect(await says("exec sleep 30")).toBe(false);

    expect(performance.now() - from).toBeGreaterThan(3900);
    expect(performance.now() - from).toBeLessThan(10_000);
  });
});

describe("the host's sleep", () => {
  it("is kept off until this process ends", async () => {
    const bin = standIn("caffeinate", 'echo "$*" > "$0.said.new"', 'mv "$0.said.new" "$0.said"');

    caffeinate(join(bin, "caffeinate"));

    const said = join(bin, "caffeinate.said");
    await vi.waitFor(() => expect(existsSync(said)).toBe(true));
    expect(readFileSync(said, "utf8")).toBe(`-i -w ${process.pid}\n`);
  });

  it("is no failure when caffeinate does not start", async () => {
    caffeinate(join(emptyDir(), "caffeinate"));

    // An error that nobody listened for would fail the run.
    await new Promise((resolve) => setTimeout(resolve, 50));
  });
});

describe("the checks of `bumbo doctor`", () => {
  const uid = process.getuid?.() as number;

  function plists() {
    const dir = emptyDir();
    const files = [join(dir, "service.plist"), join(dir, "supervisor.plist")];
    for (const file of files) writeFileSync(file, "", { mode: 0o644 });
    return files as [string, string];
  }

  it("pass on the files of both jobs", () => {
    expect(jobsInPlace(plists(), uid)).toMatchObject({
      passed: "Bumbo's launchd jobs are in place",
      fault: undefined,
    });
  });

  it("fail on a file that is missing, not root's, or that others may write", () => {
    const [first, second] = plists();
    const failed = `Bumbo's launchd job ${second} is missing`;

    chmodSync(second, 0o664);
    expect(jobsInPlace([first, second], uid)).toMatchObject({
      failed,
      fault: "others may write the file there",
    });
    chmodSync(second, 0o644);
    expect(jobsInPlace([second], uid + 1)).toMatchObject({
      failed,
      fault: "the file there is not root's",
    });
    symlinkSync(first, `${second}.link`);
    expect(jobsInPlace([first, `${second}.link`], uid)).toMatchObject({
      failed: `Bumbo's launchd job ${second}.link is missing`,
      fault: "what is there is not a file",
    });
    expect(jobsInPlace([first, `${second}.gone`], uid)).toMatchObject({
      failed: `Bumbo's launchd job ${second}.gone is missing`,
      fault: "",
    });
  });

  /** The checks on stand-ins for `sudo` and `launchctl`, and what `sudo` was asked. */
  function checked(sudo: string[], launchctl: string[]) {
    const bins = [
      standIn("sudo", 'echo "$*" >> "$0.asked"', ...sudo),
      standIn("launchctl", ...launchctl),
    ];
    vi.stubEnv("PATH", [...bins, process.env.PATH].join(delimiter));
    const [jobs, rule, answers] = macosHost("arm64").checks(pathsOf("/Users/made-up"));
    const asked = readFileSync(join(bins[0] as string, "sudo.asked"), "utf8");
    return { jobs, rule, answers, asked: asked.trim().split("\n") };
  }

  it("ask sudo of each of the five commands, letter for letter, and run none", () => {
    const { jobs, rule, asked } = checked([], []);

    expect(rule).toEqual({
      passed: "Bumbo may start and stop its own jobs",
      failed: "Bumbo may not start and stop its own jobs",
      fault: undefined,
    });
    expect(asked.toSorted()).toEqual(
      [START, STOP, KILL, START_SUPERVISOR, STOP_SUPERVISOR]
        .map((command) => command.replace("sudo -n", "-n -l"))
        .toSorted(),
    );
    // This host has none.
    expect(jobs?.failed).toBe(
      "Bumbo's launchd job /Library/LaunchDaemons/com.chan-software-services.bumbo.plist is missing",
    );
  });

  it("fail when sudo refuses one of the five", () => {
    const refusal =
      'case "$*" in *"kill SIGKILL"*) echo "sudo: a password is required" >&2; exit 1;; esac';

    expect(checked([refusal], []).rule?.fault).toBe("sudo: a password is required");
  });

  it.each([
    ["loaded", "exit 0", "launchd answers (Bumbo is loaded)", undefined],
    ["not loaded", "exit 113", "launchd answers (Bumbo is not loaded)", undefined],
  ])("say whether the service is %s, which is no fault", (_, does, passed, fault) => {
    const print = `[ "$*" = "print system/com.chan-software-services.bumbo" ] || exit 9`;

    expect(checked([], [print, does]).answers).toMatchObject({ passed, fault });
  });

  it("fail when launchd does not answer", () => {
    expect(checked([], ["echo 'no domain' >&2", "exit 5"]).answers).toMatchObject({
      failed: "launchd does not answer",
      fault: "no domain",
    });
  });
});
