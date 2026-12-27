import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

const script = fileURLToPath(new URL("../../scripts/check-ports.ts", import.meta.url));

// Git takes the repository from GIT_* variables when a hook sets them, over the working directory.
const env = Object.fromEntries(
  Object.entries(process.env).filter(([name]) => !name.startsWith("GIT_")),
);

const made: string[] = [];

afterEach(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function write(dir: string, path: string, content: string): void {
  mkdirSync(dirname(join(dir, path)), { recursive: true });
  writeFileSync(join(dir, path), content);
}

function makeRepo(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), "bumbo-ports-"));
  made.push(dir);
  execFileSync("git", ["init", "--quiet"], { cwd: dir, env });
  for (const [path, content] of Object.entries(files)) write(dir, path, content);
  execFileSync("git", ["add", "--all"], { cwd: dir, env });
  return dir;
}

function check(cwd: string) {
  const run = spawnSync(process.execPath, [script], { cwd, env, encoding: "utf8" });
  return { status: run.status, faults: run.stderr.split("\n").slice(0, -2), said: run.stdout };
}

describe("check-ports", () => {
  it("names the file, the line and the word of a system named in code, and where it belongs", () => {
    const repo = makeRepo({ "src/main.ts": 'const one = 1;\nconst host = "linux";\n' });

    expect(check(repo)).toMatchObject({
      status: 1,
      faults: ["src/main.ts:2: names linux, which belongs to src/host/"],
    });
  });

  // Each line has the word it is refused for.
  it.each([
    [
      "in any letter case, in code and in comments",
      [
        ["Linux", "// Linux ends them with the unit."],
        ["DARWIN", "case DARWIN:"],
        ["macOS", "// On macOS it does not."],
        ["systemd", "# systemd reads it"],
        ["systemctl", "systemctl --user"],
        ["journalctl", "# `journalctl` shows it"],
        ["loginctl", "loginctl"],
        ["timedatectl", "timedatectl"],
        ["launchd", "// launchd's job"],
        ["launchctl", "launchctl"],
        ["dscl", "dscl . -read"],
        ["Mac", "// It is a Mac."],
        ["MAC", "// THE MAC"],
        ["MacBook", "// your MacBook"],
      ],
    ],
    [
      "inside a longer name",
      [
        ["Linux", "const isLinux = true;"],
        ["LINUX", "const LINUX_X64 = 1;"],
        ["linux", 'const build = "node-linux-x64";'],
        ["systemd", "systemdService();"],
        ["Systemctl", "runSystemctl();"],
        ["mac", "const macHome = 1;"],
        ["Mac", "onMac2();"],
      ],
    ],
    [
      "by what only one system has",
      [
        ["/proc/", 'read("/proc/1/cmdline");'],
        ["process.platform", "if (process.platform === other) {"],
      ],
    ],
  ])("refuses a system named %s", (_how, lines) => {
    const repo = makeRepo({ "src/main.ts": lines.map(([, line]) => `${line}\n`).join("") });

    expect(check(repo)).toMatchObject({
      status: 1,
      faults: lines.map(
        ([word], index) => `src/main.ts:${index + 1}: names ${word}, which belongs to src/host/`,
      ),
    });
  });

  it("takes no part of another word for a name", () => {
    const words = ["systemDisk", "machine", "Machines", "MACHINE", "createHmac", "createHMAC"];
    const repo = makeRepo({ "src/main.ts": `${words.join("\n")}\nimac\n/process/\n` });

    expect(check(repo)).toMatchObject({ status: 0, faults: [] });
  });

  it("names every fault at once, two of one line included", () => {
    const repo = makeRepo({ "src/a.ts": "// Linux or a Mac\n", "src/b.ts": "\ndarwin\n" });

    expect(check(repo).faults).toEqual([
      "src/a.ts:1: names Linux, which belongs to src/host/",
      "src/a.ts:1: names Mac, which belongs to src/host/",
      "src/b.ts:2: names darwin, which belongs to src/host/",
    ]);
  });

  it("reads the code, the command, the scripts and the two scripts of the install", () => {
    const paths = ["bin/bumbo", "deploy/install.sh", "deploy/uninstall.sh", "scripts/tool.ts"];
    const repo = makeRepo(Object.fromEntries(paths.map((path) => [path, "# systemd\n"])));

    // From a directory inside the repository as well.
    expect(check(join(repo, "scripts")).faults).toEqual([
      "bin/bumbo:1: names systemd, which belongs to src/host/",
      "deploy/install.sh:1: names systemd, which belongs to deploy/host/",
      "deploy/uninstall.sh:1: names systemd, which belongs to deploy/host/",
      "scripts/tool.ts:1: names systemd, which belongs to src/host/",
    ]);
  });

  it("allows a name in the host port, in itself and in what it does not read", () => {
    const paths = [
      "src/host/linux/systemd.ts",
      "src/host/this-host.ts",
      "scripts/check-ports.ts",
      "deploy/RUNBOOK.md",
      "deploy/bumbo.service",
      "deploy/host/linux.sh",
      "deploy/macos/sudoers",
      "docs/adr/0002.md",
      "test/host/linux.test.ts",
      "README.md",
    ];
    const repo = makeRepo(Object.fromEntries(paths.map((path) => [path, "linux and a Mac\n"])));
    write(repo, "src/untracked.ts", "linux\n");

    expect(check(repo)).toMatchObject({ status: 0, faults: [] });
  });

  it("passes when a tracked file is deleted but the deletion is not staged", () => {
    const repo = makeRepo({ "src/main.ts": "linux\n" });
    rmSync(join(repo, "src/main.ts"));

    expect(check(repo)).toMatchObject({ status: 0, faults: [] });
  });
});
