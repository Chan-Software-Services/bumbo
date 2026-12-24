import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { releaseTag } from "../../src/engine/release.ts";
import { emptyDir } from "../support/home.ts";

const run = (command: string, args: string[], cwd?: string) =>
  execFileSync(command, args, { cwd, encoding: "utf8" }).trim();

describe("the release the code runs from", () => {
  it("is the directory under releases/ that holds it", () => {
    expect(releaseTag("/home/bumbo/app/releases/v0.2.0/src/engine/release.ts")).toBe("v0.2.0");
  });

  it("is dev in a checkout", () => {
    expect(releaseTag("/home/x/bumbo/src/engine/release.ts")).toBe("dev");
    expect(releaseTag()).toBe("dev");
  });

  // The archive is of the last commit, as an install's is, so this reads the committed module.
  it("knows its commit where `git archive` wrote it, with no repository to ask", () => {
    const app = emptyDir();
    const module = "src/engine/release.ts";
    execFileSync("tar", ["-x", "-C", app], {
      input: execFileSync("git", ["archive", "--prefix=releases/v0.1.0/", "HEAD", module]),
    });

    const release = run(process.execPath, [
      "--input-type=module",
      "--eval",
      `import { runningRelease } from ${JSON.stringify(join(app, "releases/v0.1.0", module))};
       console.log(JSON.stringify(runningRelease()));`,
    ]);

    expect(JSON.parse(release)).toEqual({
      tag: "v0.1.0",
      commit: run("git", ["rev-parse", "--short", "HEAD"]),
    });
  });
});
