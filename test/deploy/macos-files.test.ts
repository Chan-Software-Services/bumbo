// What `deploy/macos/` tells launchd and sudo, held to what the macOS adapter asks of them.
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { mayControl, PLISTS } from "../../src/host/macos/launchd.ts";
import { emptyDir } from "../support/home.ts";
import { SERVICE, SUPERVISOR } from "../support/mac.ts";

const file = (name: string) => readFileSync(`deploy/macos/${name}`, "utf8");

/** A property list of dictionaries, arrays, strings, integers and `true`, read as JSON is. */
function plist(name: string): unknown {
  const json = file(name)
    .replace(/<!--[\s\S]*?-->|<\?[^>]*>|<!DOCTYPE[^>]*>|<\/?plist[^>]*>/g, "")
    .replace(/<key>([^<]*)<\/key>/g, '"$1":')
    .replace(/<string>([^<]*)<\/string>/g, '"$1",')
    .replace(/<integer>(\d+)<\/integer>/g, "$1,")
    .replace(/<true\/>/g, "true,")
    .replace(/<dict>/g, "{")
    .replace(/<\/dict>/g, "},")
    .replace(/<array>/g, "[")
    .replace(/<\/array>/g, "],")
    .replace(/,(\s*([}\]]|$))/g, "$1");
  return JSON.parse(json);
}

afterEach(() => {
  vi.unstubAllEnvs();
});

/** What both jobs have in common. */
const JOB = {
  UserName: "bumbo",
  WorkingDirectory: "/Users/bumbo",
  EnvironmentVariables: {
    HOME: "/Users/bumbo",
    USER: "bumbo",
    LOGNAME: "bumbo",
    SHELL: "/bin/bash",
    PATH: "/usr/bin:/bin:/usr/sbin:/sbin",
  },
  KeepAlive: true,
  ExitTimeOut: 90,
};

describe("the files of a Mac", () => {
  it("describe Bumbo as a job that is kept running, with its log", () => {
    expect(plist(`${SERVICE}.plist`)).toEqual({
      ...JOB,
      Label: SERVICE,
      ProgramArguments: ["/Users/bumbo/app/current/bin/bumbo", "run"],
      ThrottleInterval: 30,
      StandardOutPath: "/Library/Logs/Bumbo/service.log",
      StandardErrorPath: "/Library/Logs/Bumbo/service.log",
    });
  });

  it("describe the supervisor as a job that is given no release", () => {
    expect(plist(`${SUPERVISOR}.plist`)).toEqual({
      ...JOB,
      Label: SUPERVISOR,
      ProgramArguments: ["/Users/bumbo/app/supervisor/bin/bumbo", "supervise"],
      ThrottleInterval: 10,
      StandardOutPath: "/Library/Logs/Bumbo/supervisor.log",
      StandardErrorPath: "/Library/Logs/Bumbo/supervisor.log",
    });
  });

  /** What these words of the shell stand for once the install's file for a Mac is read. */
  const ofInstall = (words: string) =>
    spawnSync("bash", ["-eu", "-c", `. deploy/host/darwin.sh; printf '%s\\n' ${words}`], {
      encoding: "utf8",
    })
      .stdout.trimEnd()
      .split("\n");

  it("have the labels and paths that the install has", () => {
    const [service, supervisor, servicePlist, supervisorPlist, logs, home, rule] = ofInstall(
      '"$SERVICE" "$SUPERVISOR" "$SERVICE_PLIST" "$SUPERVISOR_PLIST" "$LOGS" "$BUMBO_HOME" "$SUDO_RULE"',
    );
    expect([servicePlist, supervisorPlist]).toEqual([PLISTS.service, PLISTS.supervisor]);
    expect(rule).toBe("/etc/sudoers.d/bumbo");
    for (const [label, log] of [
      [service, "service"],
      [supervisor, "supervisor"],
    ]) {
      expect(plist(`${label}.plist`)).toMatchObject({
        Label: label,
        WorkingDirectory: home,
        StandardOutPath: `${logs}/${log}.log`,
      });
    }
  });

  it("run no program by its path that the install does not look for", () => {
    const run = readdirSync("src/host/macos").flatMap(
      (name) =>
        readFileSync(`src/host/macos/${name}`, "utf8").match(
          /(?<=")\/(usr\/)?s?bin\/[\w-]+(?=")/g,
        ) ?? [],
    );
    expect(run).toContain("/bin/launchctl");
    expect(ofInstall(`"\${NEEDED_PROGRAMS[@]}"`)).toEqual(
      expect.arrayContaining([...new Set(run)]),
    );
  });

  it("have the names that the adapter looks for", () => {
    expect(Object.values(PLISTS).map((path) => path.split("/").at(-1))).toEqual([
      `${SERVICE}.plist`,
      `${SUPERVISOR}.plist`,
    ]);
  });

  it("let Bumbo's user run the adapter's five commands as root, and no other", () => {
    const bin = emptyDir();
    writeFileSync(join(bin, "sudo"), `#!/bin/sh\necho "$*" >>"${bin}/asked"\n`);
    chmodSync(join(bin, "sudo"), 0o755);
    vi.stubEnv("PATH", `${bin}${delimiter}${process.env.PATH}`);
    expect(mayControl().fault).toBeUndefined();
    const asked = readFileSync(join(bin, "asked"), "utf8").trimEnd().split("\n");

    const rules = file("sudoers")
      .split("\n")
      .filter((line) => line !== "" && !line.startsWith("#"));
    expect(rules).toHaveLength(5);
    expect(rules.map((rule) => rule.replace(/^bumbo ALL=\(root\) NOPASSWD: /, "-n -l "))).toEqual(
      asked,
    );
    expect(rules.join()).not.toMatch(/[*?[\]!\\]/);
  });

  it.skipIf(!existsSync("/usr/sbin/visudo"))("have a rule that sudo can read", () => {
    const { status, stderr } = spawnSync("/usr/sbin/visudo", ["-cf", "deploy/macos/sudoers"]);
    expect([status, String(stderr)]).toEqual([0, ""]);
  });
});
