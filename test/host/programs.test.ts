import { describe, expect, it } from "vitest";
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
});
