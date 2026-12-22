import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach } from "vitest";
import { createHome, type NewHome } from "../../src/home/home.ts";

/** The author of every commit Bumbo makes. */
export const BUMBO = "Bumbo <bumbo@localhost>";

// Every home here is made up and lives in the temporary directory.
const made: string[] = [];

afterEach(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});

export function emptyDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "bumbo-home-"));
  made.push(dir);
  return dir;
}

export function freshHome(settings: NewHome["settings"] = {}): string {
  const dir = emptyDir();
  createHome(dir, { soul: "You are Bumbo, a made-up voice.\n", settings });
  return dir;
}

export interface TestClock {
  now: () => Date;
  set: (time: string) => void;
}

export function testClock(time: string): TestClock {
  let current = new Date(time);
  return {
    now: () => current,
    set: (next) => {
      current = new Date(next);
    },
  };
}

export function read(home: string, path: string): string {
  return readFileSync(join(home, path), "utf8");
}

export function write(home: string, path: string, content: string): void {
  writeFileSync(join(home, path), content);
}

// Git here is Daniel's own: no GIT_* from a hook, and nothing from this machine's configuration.
const env = {
  ...Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith("GIT_"))),
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_AUTHOR_NAME: "Daniel",
  GIT_AUTHOR_EMAIL: "daniel@example.com",
  GIT_COMMITTER_NAME: "Daniel",
  GIT_COMMITTER_EMAIL: "daniel@example.com",
};

export function git(home: string, ...args: string[]): string {
  return execFileSync("git", args, { cwd: home, env, encoding: "utf8" });
}

/** The home's commits, newest first, as `author: subject`. */
export function commits(home: string): string[] {
  return git(home, "log", "--format=%an <%ae>: %s").trimEnd().split("\n");
}
