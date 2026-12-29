import { execFileSync } from "node:child_process";
import { mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { gitHubApi } from "../../src/updater/github.ts";
import { hostFault, needsInstall } from "../../src/updater/host-files.ts";
import { type FakeGitHub, fakeGitHub, REPO, type ReleaseFiles } from "../support/github.ts";
import { emptyDir } from "../support/home.ts";

const COMMIT = "a1".repeat(20);
/** What the release that runs has at the paths that only the install writes. */
const RUNS = { "deploy/unit": "[Service]\n", "deploy/jobs/one": "one\n", "deploy/jobs/two": "" };
const INSTALL_FILES = ["deploy/unit", "deploy/jobs"];

describe("whether a release needs the install", () => {
  let github: FakeGitHub;
  let root: string;
  let current: string;

  const write = (path: string, text: string) => {
    const file = join(root, "releases", "v0.1.0", path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, text);
    return file;
  };

  beforeEach(async () => {
    github = await fakeGitHub();
    root = emptyDir();
    for (const [path, text] of Object.entries(RUNS)) write(path, text);
    current = join(root, "current");
    symlinkSync(join("releases", "v0.1.0"), current);
  });

  /** Whether a release with `files` needs the install, on a host that runs the one above. */
  const needs = (files: ReleaseFiles, installFiles = INSTALL_FILES) => {
    github.publish("v0.2.0", COMMIT, files);
    return needsInstall(gitHubApi(REPO, { api: github.url }), COMMIT, { installFiles, current });
  };

  it("does not, when it has the same such files, whatever else it changes", async () => {
    expect(await needs({ ...RUNS, "deploy/other": "new\n" })).toBe(false);
  });

  it("does, when a byte of one has changed", async () => {
    expect(await needs({ ...RUNS, "deploy/unit": "[service]\n" })).toBe(true);
  });

  it("does, when it has one more", async () => {
    expect(await needs({ ...RUNS, "deploy/jobs/three": "" })).toBe(true);
  });

  it("does, when it has one no more", async () => {
    const { "deploy/jobs/two": _, ...fewer } = RUNS;
    expect(await needs(fewer)).toBe(true);
  });

  it("does, when it has all of a path that the running release lacks, or the other way", async () => {
    expect(await needs(RUNS, [...INSTALL_FILES, "deploy/neither"])).toBe(false);

    rmSync(join(current, "deploy/unit"));
    expect(await needs(RUNS)).toBe(true);

    write("deploy/unit", RUNS["deploy/unit"]);
    const { "deploy/unit": _, ...without } = RUNS;
    github = await fakeGitHub();
    expect(await needs(without)).toBe(true);
  });

  it("does, when either has a directory inside a directory, whatever is in it", async () => {
    const nested = { ...RUNS, "deploy/jobs/more/three": "three\n" };
    expect(await needs(nested)).toBe(true);

    write("deploy/jobs/more/three", "three\n");
    expect(await needs(nested)).toBe(true);
    github = await fakeGitHub();
    expect(await needs(RUNS)).toBe(true);
  });

  it("does, when either has a link in place of a file", async () => {
    // A link's id is that of a file with the link's target in it.
    write("deploy/jobs/two", "one");
    const linked = { ...RUNS, "deploy/jobs/two": { link: "one" } };
    expect(await needs({ ...RUNS, "deploy/jobs/two": "one" })).toBe(false);
    github = await fakeGitHub();
    expect(await needs(linked)).toBe(true);

    rmSync(join(current, "deploy/jobs/two"));
    symlinkSync("one", join(current, "deploy/jobs/two"));
    expect(await needs(linked)).toBe(true);
  });

  it("knows a file by the id that git has for it", async () => {
    const file = write("deploy/unit", "Beschreibung=für Ünits \u{1f426}\r\n\0");
    const id = execFileSync("git", ["hash-object", "--no-filters", file], { encoding: "utf8" });
    const api = {
      ...gitHubApi(REPO, { api: github.url }),
      files: async () => new Map([["deploy/unit", id.trim()]]),
    };

    const asked = { installFiles: ["deploy/unit"], current };
    expect(await needsInstall(api, COMMIT, asked)).toBe(false);
  });

  it("is not known when GitHub does not say", async () => {
    github.answer(500, "/contents/deploy/jobs");
    await expect(needs(RUNS)).rejects.toThrow(
      `GitHub answered 500 to /repos/${REPO}/contents/deploy/jobs?ref=${COMMIT}`,
    );
  });
});

describe("the fault of a host", () => {
  const passes = { passed: "It is there", failed: "It is gone", fault: undefined };

  it("is none when every check passes", () => {
    expect(hostFault([passes, passes])).toBeUndefined();
  });

  it("is the first that a check found, in the words of `bumbo doctor`", () => {
    const fails = { passed: "", failed: "The manager does not answer", fault: "exit 1" };
    expect(hostFault([passes, fails, { ...fails, fault: "exit 2" }])).toBe(
      "The manager does not answer: exit 1",
    );
  });

  it("is what failed alone when the check says no more of it", () => {
    expect(hostFault([{ passed: "", failed: "No bus", fault: "" }, passes])).toBe("No bus");
  });
});
