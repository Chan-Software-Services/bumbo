// Steps 4 and 7 of `deploy/host/darwin.sh`, run on stand-ins for the programs of a Mac.
import { chmodSync, mkdirSync, readlinkSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  changes,
  fromHead,
  type Mac,
  mode,
  SERVICE,
  SUPERVISOR,
  standInMac,
} from "../support/mac.ts";

describe("step 4's files on a Mac", () => {
  const FILES = [
    [`Library/LaunchDaemons/${SERVICE}.plist`, `${SERVICE}.plist`],
    [`Library/Bumbo/${SUPERVISOR}.plist`, `${SUPERVISOR}.plist`],
  ] as const;
  const WRITE = ["write_service", 'echo "$changed"'];
  const LOG_FILES = ["service.log", "supervisor.log"].map((name) => `Library/Logs/Bumbo/${name}`);

  /** Every file as the spec has it: the plists root's at 644, the logs bumbo's at 600. */
  const inPlace = (mac: Mac) => {
    for (const [path, name] of FILES) {
      expect(mac.read(path)).toBe(fromHead(name));
      expect(mode(mac.at(path))).toBe("644");
      expect(mac.owner(mac.at(path))).toBe("root");
    }
    for (const path of LOG_FILES) {
      expect([mode(mac.at(path)), mac.owner(mac.at(path))]).toEqual(["600", "bumbo"]);
    }
    for (const dir of ["Library/Bumbo", "Library/Logs/Bumbo"]) {
      expect([mode(mac.at(dir)), mac.owner(mac.at(dir))]).toEqual(["755", "root"]);
    }
  };

  it("are written, starting nothing, and a second run changes nothing", () => {
    const mac = standInMac();
    expect(mac.run(WRITE)).toEqual({ stdout: "true\n", stderr: "", status: 0 });
    inPlace(mac);
    expect(mac.asked().join("\n")).not.toContain("bootstrap");

    expect(mac.run(WRITE)).toEqual({ stdout: "false\n", stderr: "", status: 0 });
    expect(changes(mac)).toEqual([]);
  });

  it.each(FILES)("has the job of %s unloaded before it is replaced", (path, name) => {
    const mac = standInMac();
    mac.run(WRITE);
    mac.write(path, "another\n");
    const label = name.replace(".plist", "");
    mac.write(`loaded/${label}`, "\n");
    mac.asked();

    expect(mac.run(WRITE, { bootout_takes: "3" }).stdout).toBe("true\n");
    const asked = mac.asked().filter((line) => /launchctl|mv/.test(line));
    const print = `launchctl print system/${label}`;
    expect(asked).toEqual([
      print,
      `launchctl bootout system/${label}`,
      ...Array(5).fill(print),
      `mv -f ${mac.at(path)}.new ${mac.at(path)}`,
    ]);
    inPlace(mac);
  });

  it("are finished by the next run when one was cut short between the two", () => {
    const mac = standInMac();
    mac.run(WRITE);
    mac.write(FILES[0][0], "another\n");
    mac.write(`loaded/${SERVICE}`, "\n");
    expect(mac.run(["mv() { exit 9; }", ...WRITE]).status).toBe(9);
    expect(mac.read(FILES[0][0])).toBe("another\n");
    expect(mac.has(`loaded/${SERVICE}`)).toBe(false);

    expect(mac.run(WRITE).stdout).toBe("true\n");
    inPlace(mac);
  });

  it("are not replaced while their job does not end", () => {
    const mac = standInMac();
    mac.run(WRITE);
    mac.write(FILES[0][0], "another\n");
    mac.write(`loaded/${SERVICE}`, "\n");
    const { stderr, status } = mac.run(WRITE, { bootout_takes: "1000" });
    expect(stderr).toContain(SERVICE);
    expect(status).toBe(1);
    expect(mac.read(FILES[0][0])).toBe("another\n");
  });

  it.each([
    ["a plist that others may write", (mac: Mac) => chmodSync(mac.at(FILES[0][0]), 0o666)],
    ["a plist of another's", (mac: Mac) => mac.run([`chown daniel '${mac.at(FILES[1][0])}'`])],
    ["a log that others may read", (mac: Mac) => chmodSync(mac.at(LOG_FILES[0] as string), 0o644)],
    [
      "a log that is root's",
      (mac: Mac) => mac.run([`chown root '${mac.at(LOG_FILES[1] as string)}'`]),
    ],
    ["no log", (mac: Mac) => rmSync(mac.at(LOG_FILES[1] as string))],
    ["a directory that others may write", (mac: Mac) => chmodSync(mac.paths.LOGS, 0o777)],
  ])("are put right after %s, and the log keeps its lines", (_, before) => {
    const mac = standInMac();
    mac.run(WRITE);
    mac.write(LOG_FILES[0] as string, "a line\n");
    before(mac);

    expect(mac.run(WRITE)).toEqual({ stdout: "true\n", stderr: "", status: 0 });
    inPlace(mac);
    expect(mac.read(LOG_FILES[0] as string)).toBe("a line\n");
    expect(mac.run(WRITE).stdout).toBe("false\n");
  });
});

describe("the service on a Mac", () => {
  const PRINT = `launchctl print system/${SERVICE}`;
  const BOOTOUT = `launchctl bootout system/${SERVICE}`;
  const RUNNING = [
    "daniel     1  4000 /Users/daniel/node /Users/daniel/bumbo run",
    "bumbo      1  4100 /Users/bumbo/app/current/node main.ts supervise",
    "bumbo      1  4242 /Users/bumbo/app/current/node main.ts run",
    "bumbo   4242  4343 /Users/bumbo/opencode run",
    "",
  ].join("\n");
  const withPlist = () => {
    const mac = standInMac();
    mac.run(["write_service"]);
    mac.asked();
    return mac;
  };
  const BOOTSTRAP = (mac: Mac) => `launchctl bootstrap system ${mac.paths.SERVICE_PLIST}`;
  const launchd = (mac: Mac) => mac.asked().filter((line) => line.startsWith("launchctl"));

  it("is enabled by its label, which counts as no change", () => {
    const mac = withPlist();
    expect(mac.run(["service_enable", 'echo "$changed"']).stdout).toBe("false\n");
    expect(launchd(mac)).toEqual([`launchctl enable system/${SERVICE}`]);
  });

  it("is running, waiting or stopped", () => {
    const mac = withPlist();
    const state = () => mac.run(["service_state"]).stdout;
    expect(state()).toBe("stopped\n");
    mac.write(`loaded/${SERVICE}`, "\n");
    expect(state()).toBe("waiting\n");
    mac.write("ps", RUNNING);
    expect(state()).toBe("running\n");
    expect(mac.run(["service_state"], { launchd_breaks: "1" }).status).toBe(1);
  });

  it("is started once, and again by a restart", () => {
    const mac = withPlist();
    expect(mac.run(["service_start"]).status).toBe(0);
    expect(launchd(mac)).toEqual([PRINT, BOOTSTRAP(mac)]);
    expect(mac.run(["service_start"]).status).toBe(0);
    expect(launchd(mac)).toEqual([PRINT]);
    expect(mac.run(["service_restart"]).status).toBe(0);
    expect(launchd(mac)).toEqual([PRINT, BOOTOUT, PRINT, PRINT, PRINT, BOOTSTRAP(mac)]);
    expect(mac.run(["service_stop"]).status).toBe(0);
    expect(mac.has(`loaded/${SERVICE}`)).toBe(false);
  });

  it("is given to launchd three times, and then says where Bumbo's switch is", () => {
    const mac = withPlist();
    expect(mac.run(["service_start"], { bootstrap_fails: "2" }).status).toBe(0);
    mac.run(["service_stop"]);
    mac.write("tried", "0");
    const { stderr, status } = mac.run(["service_start"], { bootstrap_fails: "3" });
    expect(stderr).toContain("System Settings, General, Login Items & Extensions");
    expect(stderr).toContain("Bootstrap failed: 5: Input/output error");
    expect(status).toBe(1);
    expect(mac.read("tried")).toBe("3\n");
  });

  it.each([
    ["UTC", "2026-12-29T11:00:00Z"],
    ["Asia/Taipei", "2026-12-29T03:00:00Z"],
  ])("tells when it started, in the zone %s", (TZ, instant) => {
    const mac = standInMac();
    expect(mac.run(["service_started_at"], { TZ })).toEqual({ stdout: "", stderr: "", status: 0 });
    mac.write("ps", RUNNING);
    const { stdout } = mac.run(["service_started_at"], { TZ });
    expect(stdout).toBe(`${Date.parse(instant) / 1000}\n`);
  });

  it("tells what was logged since a time, with the lines that have none", () => {
    const mac = withPlist();
    const since = [`log_since ${Date.parse("2026-12-29T03:00:00Z") / 1000}`];
    expect(mac.run(since)).toEqual({ stdout: "", stderr: "", status: 0 });
    mac.write(
      "Library/Logs/Bumbo/service.log",
      [
        "no time yet",
        "2026-12-29T02:59:59.999Z before",
        "  at before",
        "2026-12-29T03:00:00.000Z after",
        "  at after",
        "",
      ].join("\n"),
    );
    const vars = { TZ: "Asia/Taipei" };
    expect(mac.run(since, vars).stdout).toBe("2026-12-29T03:00:00.000Z after\n  at after\n");
    rmSync(mac.at("Library/Logs/Bumbo/service.log"));
    expect(mac.run(since)).toEqual({ stdout: "", stderr: "", status: 0 });
  });

  it("names the command that shows its log", () => {
    expect(standInMac().run(["LOGS=/Library/Logs/Bumbo", "log_name"]).stdout).toBe(
      "sudo tail -n 50 /Library/Logs/Bumbo/service.log\n",
    );
  });
});

describe("step 7 on a Mac", () => {
  const OK = "ok    An update may stop and start Bumbo";
  const cannot = (mac: Mac) =>
    `An update could not stop and start Bumbo: do not press Update, and send the team the last lines of ${mac.paths.LOGS}/supervisor.log.\n`;
  const DONE = "7. Bumbo enabled and started, and its self-check";
  const PASSED = '{ "model": true, "probe": "pass" }';
  const NO_SERVER = "The bot is in no server";

  /** A Mac after steps 1 to 4, with a Bumbo that logs, at its start, that it is in no server. */
  const installed = () => {
    const mac = standInMac();
    mac.run(["step_user", "write_service"]);
    mkdirSync(mac.at("Users/bumbo/app/state"), { recursive: true });
    mac.write("Library/Logs/Bumbo/service.log", `2026-01-01T00:00:00.000Z ${NO_SERVER}\n`);
    mac.asked();
    return mac;
  };
  /** Once the job is loaded, the first wait has it log, and the second has it checked. */
  const step7 = (mac: Mac, { ci = false, vars = {}, says = NO_SERVER } = {}) =>
    mac.run(
      [
        `ci=${ci} name=v1.0.0 NODE_BIN='${dirname(process.execPath)}' BUMBO=bumbo CHECK_WAIT_MINUTES=1`,
        'CHECK="$APP/state/selfcheck-$name.json" waits=0',
        "NO_SERVER='The bot is in no server'",
        'run_bumbo() { echo "bumbo $*"; }',
        "sleep() {",
        `  [[ -f "$MAC/loaded/${SERVICE}" ]] || return 0`,
        "  waits=$((waits + 1))",
        `  if ((waits == 1)); then /usr/bin/date -u "+%Y-%m-%dT%H:%M:%S.999Z ${says}" >>"$LOGS/service.log"; fi`,
        `  if ((waits == 2)); then echo '${PASSED}' >"$CHECK"; fi`,
        "}",
        "step_start",
      ],
      vars,
    );
  const supervisor = (mac: Mac) =>
    mac.asked().filter((line) => /launchctl boot/.test(line) && line.includes(SUPERVISOR));

  it("starts Bumbo, shows its invite link, waits for the self-check and tries the supervisor", () => {
    const mac = installed();
    const { stdout, stderr, status } = step7(mac);
    expect(stdout.split("\n")).toEqual([
      "bumbo doctor",
      expect.stringContaining("The bot is in no server yet."),
      "bumbo invite-url",
      PASSED,
      OK,
      `${DONE}: done`,
      "",
    ]);
    expect([stderr, status]).toEqual(["", 0]);
    expect(mac.has(`loaded/${SERVICE}`)).toBe(true);
    expect(supervisor(mac)).toEqual([`launchctl bootstrap system ${mac.paths.SUPERVISOR_PLIST}`]);
    expect(readlinkSync(mac.at("Users/bumbo/app/supervisor"))).toBe(
      join(mac.paths.BUMBO_HOME, "app/releases/v1.0.0"),
    );
  });

  it("does not take what an earlier start logged for its own", () => {
    expect(step7(installed(), { says: "ready" }).stdout).not.toContain("invite-url");
  });

  it("tries the supervisor on a rerun too, which changes nothing", () => {
    const mac = installed();
    step7(mac);
    mac.asked();
    mac.write("ps", "bumbo 1 4242 node main.ts run\n");
    const { stdout } = step7(mac, { vars: { ps_started: "Thu Jan  1 00:00:00 2026" } });
    expect(stdout.split("\n")).toEqual(["bumbo doctor", PASSED, OK, `${DONE}: already done`, ""]);
    expect(supervisor(mac)).toHaveLength(1);
  });

  it("does not try the supervisor while an update is recorded as running", () => {
    const mac = installed();
    mac.write("Users/bumbo/app/state/update.json", '{ "state": "running" }');
    const { stdout, status } = step7(mac);
    expect(stdout).not.toContain(OK);
    expect(status).toBe(0);
    expect(supervisor(mac)).toEqual([]);
  });

  it("unloads a supervisor that stays loaded, and fails, on a rerun too", () => {
    const mac = installed();
    for (const first of [true, false]) {
      const { stdout, stderr, status } = step7(mac, { vars: { supervisor_stays: "1" } });
      expect(stdout, String(first)).not.toContain(OK);
      expect([stderr, status]).toEqual([cannot(mac), 1]);
      expect(mac.has(`loaded/${SUPERVISOR}`)).toBe(false);
    }
  });

  it("stops at once, without a restart, when launchd does not say whether Bumbo is loaded", () => {
    const mac = installed();
    const { stdout, stderr, status } = step7(mac, { vars: { launchd_breaks: "1" } });
    expect(stdout).toBe("bumbo doctor\n");
    expect(stderr).toBe(
      `launchd did not say whether it has ${SERVICE}, but 1: restart the Mac, and run this again.\n`,
    );
    expect(status).toBe(1);
    expect(mac.asked().filter((line) => line.startsWith("launchctl print"))).toHaveLength(1);
  });

  it("unloads a supervisor that is loaded before it tries it", () => {
    const mac = installed();
    mac.write(`loaded/${SUPERVISOR}`, "\n");
    expect(step7(mac).status).toBe(0);
    expect(supervisor(mac)).toEqual([
      `launchctl bootout system/${SUPERVISOR}`,
      `launchctl bootstrap system ${mac.paths.SUPERVISOR_PLIST}`,
    ]);
  });

  it("loads nothing with `--ci`", () => {
    const mac = installed();
    const { stdout, status } = step7(mac, { ci: true });
    expect(stdout).toBe(
      "bumbo doctor\n7. Bumbo enabled in launchd, and bumbo doctor: already done\n",
    );
    expect(status).toBe(0);
    expect(mac.asked()).toEqual([`launchctl enable system/${SERVICE}`]);
  });
});

describe("the way on after a stopped install of a Mac", () => {
  it("is to run it again or to take out what it did, on stderr", () => {
    const { stdout, stderr } = standInMac().run(["way_on"]);
    expect(stdout).toBe("");
    expect(stderr).toMatch(
      /run this again.*`sudo \.\/deploy\/uninstall\.sh` takes out what it did/i,
    );
  });
});
