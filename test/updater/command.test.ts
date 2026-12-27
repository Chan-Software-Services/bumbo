import { type ChildProcess, spawn } from "node:child_process";
import { once } from "node:events";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import type { Paths } from "../../src/cli/paths.ts";
import { freshUpdate, type Update } from "../../src/updater/update.ts";
import { emptyDir } from "../support/home.ts";
import { FROM, installed, TAG } from "../support/updater.ts";

const WRAPPER = fileURLToPath(new URL("../../bin/bumbo", import.meta.url));

/** An update to a release that no test here gets as far as cloning. */
function update(change: Partial<Update> = {}): Update {
  const fresh = freshUpdate({
    tag: TAG,
    commit: "1".repeat(40),
    from: FROM,
    skipModelCheck: false,
    updateId: "update-1",
    attemptId: "attempt-0",
    at: new Date("2026-01-01T00:00:00Z"),
  });
  return { ...fresh, ...change };
}

/** The processes a test started, which it ends whatever it found. */
const started: (ChildProcess | number)[] = [];

afterEach(() => {
  for (const one of started.splice(0)) {
    try {
      if (typeof one === "number") process.kill(one, "SIGKILL");
      else one.kill("SIGKILL");
    } catch {
      // It has ended.
    }
  }
});

/** A directory of stand-ins for the programs the supervisor runs, and what they leave behind. */
function stubs() {
  const dir = emptyDir();
  const gitPid = join(dir, "git.pid");
  const asked = join(dir, "systemctl.asked");
  const program = (name: string, lines: string[]) => {
    writeFileSync(join(dir, name), ["#!/usr/bin/env bash", ...lines, ""].join("\n"));
    chmodSync(join(dir, name), 0o755);
  };
  // A clone that never returns.
  program("git", [`echo $$ > "${gitPid}"`, "exec sleep 600"]);
  program("systemctl", [`echo "$*" >> "${asked}"`, 'if [ "$2" = show ]; then echo active; fi']);
  return {
    dir,
    gitPid: () => (existsSync(gitPid) ? Number(readFileSync(gitPid, "utf8")) : undefined),
    asked: () => (existsSync(asked) ? readFileSync(asked, "utf8").trimEnd().split("\n") : []),
  };
}

/** Starts `bumbo supervise <args>` as its unit does, on the host under `paths.root`. */
function supervise(paths: Paths, path: string, ...args: string[]) {
  mkdirSync(join(paths.home, "settings"), { recursive: true });
  writeFileSync(join(paths.home, "settings/bumbo.json"), "{}");
  const child = spawn(WRAPPER, ["supervise", ...args], {
    env: { PATH: `${path}:${process.env.PATH}`, HOME: paths.root, BUMBO_NODE: process.execPath },
    stdio: ["ignore", "pipe", "pipe"],
  });
  started.push(child);
  let output = "";
  for (const stream of [child.stdout, child.stderr]) {
    stream.setEncoding("utf8").on("data", (chunk) => {
      output += chunk;
    });
  }
  const exit = once(child, "close").then(([code]) => ({ code: code as number | null, output }));
  return { child, exit };
}

async function until<T>(found: () => T | undefined): Promise<T> {
  for (;;) {
    const value = found();
    if (value !== undefined) return value;
    await wait(20);
  }
}

function runs(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

describe("bumbo supervise", () => {
  it.each(["SIGTERM", "SIGINT", "SIGHUP"] as const)(
    "exits 75 at once on %s, and ends what it started",
    async (signal) => {
      const paths = installed(update());
      const programs = stubs();
      const { child, exit } = supervise(paths, programs.dir, TAG);
      const clone = await until(programs.gitPid);
      started.push(clone);

      child.kill(signal);

      expect((await exit).code).toBe(75);
      await until(() => (runs(clone) ? undefined : true));
      const left = JSON.parse(readFileSync(join(paths.state, "update.json"), "utf8"));
      expect(left).toMatchObject({ state: "running", step: "1", runs: 1 });
    },
  );

  it("leaves a checked update as it is, however often it is started", async () => {
    const paths = installed(update({ state: "checked", step: "4" }));
    const programs = stubs();
    const before = readFileSync(join(paths.state, "update.json"), "utf8");

    for (let start = 0; start < 6; start++) {
      expect(await supervise(paths, programs.dir, TAG).exit).toMatchObject({ code: 0 });
    }

    expect(readFileSync(join(paths.state, "update.json"), "utf8")).toBe(before);
    expect(JSON.parse(before).runs).toBe(0);
    expect(programs.asked()).toEqual(
      Array(6).fill("--user show -p ActiveState --value bumbo.service"),
    );
    expect(programs.gitPid()).toBeUndefined();
    // Six real starts, each of which takes seconds on a busy machine.
  }, 120_000);

  it("does nothing for a tag that is not the update's", async () => {
    const paths = installed(update());
    const programs = stubs();
    const before = readFileSync(join(paths.state, "update.json"), "utf8");

    const { code, output } = await supervise(paths, programs.dir, "v0.2.0").exit;

    expect(output.trim()).toBe(`the update is to ${TAG}, not to v0.2.0: nothing is done`);
    expect(code).toBe(0);
    expect(readFileSync(join(paths.state, "update.json"), "utf8")).toBe(before);
    expect(programs.asked()).toEqual([]);
  });

  it("says how it is used when it is given two tags", async () => {
    const paths = installed(update());

    const { code, output } = await supervise(paths, stubs().dir, TAG, TAG).exit;

    expect(output).toContain("bumbo supervise [<tag>]");
    expect(code).toBe(2);
  });
});
