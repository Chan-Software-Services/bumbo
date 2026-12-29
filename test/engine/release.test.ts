import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { compareTags, isVersion, releaseTag } from "../../src/engine/release.ts";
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

describe("a release's name", () => {
  it("is a version when it reads vX.Y.Z and nothing else", () => {
    const others = ["dev", "ci-0123abc", "v0.2", "v0.2.0-rc1", "0.2.0", ""];

    expect(["v0.2.0", "v10.0.12"].filter(isVersion)).toEqual(["v0.2.0", "v10.0.12"]);
    expect(others.filter(isVersion)).toEqual([]);
  });
});

describe("the order of release tags", () => {
  it("is by number, part by part, and not by letter", () => {
    expect(compareTags("v0.10.0", "v0.9.9")).toBeGreaterThan(0);
    expect(compareTags("v0.2.0", "v0.2.1")).toBeLessThan(0);
    expect(compareTags("v1.0.0", "v0.99.99")).toBeGreaterThan(0);
    expect(compareTags("v0.2.0", "v0.2.0")).toBe(0);
  });

  it("puts a tag that is no version below every version", () => {
    expect(compareTags("dev", "v0.0.1")).toBeLessThan(0);
    expect(compareTags("v0.0.1", "ci-0123abc")).toBeGreaterThan(0);
    expect(compareTags("dev", "ci-0123abc")).toBe(0);
    expect(compareTags("v0.2", "v0.1.0")).toBeLessThan(0);
  });
});
