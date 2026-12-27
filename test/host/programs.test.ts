import { describe, expect, it, onTestFinished, vi } from "vitest";
import { programs } from "../../src/host/programs.ts";
import { notedGroups, oneProgram } from "../support/groups.ts";

const node = (script: string, given: Parameters<typeof programs>[0] = undefined) =>
  programs(given).run(process.execPath, ["-e", script], { signal: AbortSignal.timeout(20_000) });

describe("the programs Bumbo runs", () => {
  it("are told to the host's process groups as they start and as they end", async () => {
    const groups = notedGroups();

    await node("", groups);

    expect(groups.told).toEqual(oneProgram(groups));
  });

  it("are told as ended when they fail too", async () => {
    const groups = notedGroups();

    await expect(node("process.exit(3)", groups)).rejects.toThrow("exited 3");

    expect(groups.told).toEqual(oneProgram(groups));
  });

  it("tell no group of a program that did not start", async () => {
    const groups = notedGroups();

    await expect(
      programs(groups).run("no-such-program", [], { signal: AbortSignal.timeout(20_000) }),
    ).rejects.toThrow("no-such-program did not start");

    expect(groups.told).toEqual([]);
  });

  it("fail with the code they exited with", async () => {
    await expect(node("console.error('no bus'); process.exit(3)")).rejects.toMatchObject({
      message: `${process.execPath} -e exited 3: no bus`,
      exitCode: 3,
    });
  });

  it("fail with no code when a signal ended them", async () => {
    const error = await node("process.kill(process.pid, 'SIGKILL')").catch((error) => error);

    expect(error.message).toContain("was ended by SIGKILL");
    expect(error).not.toHaveProperty("exitCode");
  });

  it("are left to run on, and waited for no longer, when they may not be killed", async () => {
    const kill = process.kill.bind(process);
    const refused = vi.spyOn(process, "kill").mockImplementation(() => {
      throw Object.assign(new Error("kill EPERM"), { code: "EPERM" });
    });
    const groups = notedGroups();
    let group = 0;
    onTestFinished(() => {
      refused.mockRestore();
      kill(-group, "SIGKILL");
    });
    const started: typeof groups.started = (pid) => {
      group = pid;
    };
    const limit = new AbortController();
    const run = programs({ ...groups, started }).run(
      process.execPath,
      ["-e", "setInterval(() => {}, 1000)"],
      { signal: limit.signal },
    );

    limit.abort();

    await expect(run).rejects.toThrow("may not be ended, and was left to run on");
    // It still runs.
    expect(() => kill(-group, 0)).not.toThrow();
  });
});
