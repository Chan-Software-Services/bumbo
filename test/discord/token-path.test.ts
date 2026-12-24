import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";

const ROOT = join(import.meta.dirname, "..", "..");

// It catches an accident: what holds once Bumbo is installed is the token's reset (docs/adr/0008).
it("names the test token's file nowhere but in the live tests and the docs", () => {
  const tracked = execFileSync("git", ["ls-files", "-z"], { cwd: ROOT, encoding: "utf8" })
    .split("\0")
    .filter((file) => file && existsSync(join(ROOT, file)));
  expect(tracked).toContain("test/discord/live.ts");

  const naming = tracked.filter(
    (file) =>
      !file.startsWith("test/discord/") &&
      !file.startsWith("docs/") &&
      readFileSync(join(ROOT, file)).includes("bumbo-test/discord-token"),
  );

  expect(naming).toEqual([]);
});
