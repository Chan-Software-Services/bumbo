import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { emptyDir, read, write } from "../support/home.ts";

const SCRIPT = fileURLToPath(new URL("../../scripts/create-home.ts", import.meta.url));

/** A made-up first `SOUL.md`, as a file the script is pointed at. */
function soulFile(): string {
  const file = join(emptyDir(), "SOUL.template.md");
  writeFileSync(file, "You are Bumbo, a made-up voice.\n");
  return file;
}

/** Runs the script as the install does. */
function createHome(...args: string[]) {
  return spawnSync(process.execPath, [SCRIPT, ...args], { encoding: "utf8" });
}

describe("scripts/create-home.ts", () => {
  it("writes a home with the first SOUL.md and the install's answers", () => {
    const home = join(emptyDir(), "home");

    const { status, stdout } = createHome(home, soulFile(), "100200300400500600", "Europe/Lisbon");

    expect(stdout).toBe("written\n");
    expect(status).toBe(0);
    expect(read(home, "SOUL.md")).toBe("You are Bumbo, a made-up voice.\n");
    expect(JSON.parse(read(home, "settings/bumbo.json"))).toMatchObject({
      danielUserId: "100200300400500600",
      zone: "Europe/Lisbon",
    });
  });

  it("leaves a home that is already there as it is, and says so", () => {
    const home = join(emptyDir(), "home");
    createHome(home, soulFile(), "100200300400500600", "Europe/Lisbon");
    write(home, "SOUL.md", "Daniel's own words.\n");

    const { status, stdout } = createHome(home, soulFile());

    expect(stdout).toBe("already there\n");
    expect(status).toBe(0);
    expect(read(home, "SOUL.md")).toBe("Daniel's own words.\n");
    expect(JSON.parse(read(home, "settings/bumbo.json")).zone).toBe("Europe/Lisbon");
  });

  it("refuses a zone that is none, and writes no home", () => {
    const home = join(emptyDir(), "home");

    const { status, stderr } = createHome(home, soulFile(), "100200300400500600", "Mars/Olympus");

    expect(stderr).toContain("zone: not an IANA time zone");
    expect(status).toBe(1);
    expect(() => read(home, "SOUL.md")).toThrow();
  });
});
