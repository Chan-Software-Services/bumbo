// `deploy/host/darwin.sh`, run on stand-ins for the programs of a Mac.
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, readlinkSync, rmSync, statSync, symlinkSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { SERVICE, SUPERVISOR, standInMac } from "../support/mac.ts";

type Mac = ReturnType<typeof standInMac>;

const mode = (path: string) => (statSync(path).mode & 0o777).toString(8);

/** What was asked of the stand-ins that would have changed something of the Mac. */
const CHANGES =
  /^(chown|mv|install|dscl \. -(?!list|read)|launchctl (?!print)|visudo|sudo|xcode-select --install)/;
const changes = (mac: Mac) => mac.asked().filter((line) => CHANGES.test(line));

describe("the kind of Node build", () => {
  it.each([
    ["1", "darwin-arm64 sha256-darwin-arm64"],
    ["0", "darwin-x64 sha256-darwin-x64"],
    ["", "darwin-x64 sha256-darwin-x64"],
  ])("when the processor's `hw.optional.arm64` is %j is %s", (said, build) => {
    const { stdout } = standInMac().run([
      `sysctl() { [[ "$*" == "-n hw.optional.arm64" && -n '${said}' ]] && echo '${said}'; }`,
      "source deploy/host/darwin.sh",
      'echo "$NODE_BUILD $NODE_PIN_KEY"',
    ]);
    expect(stdout).toBe(`${build}\n`);
  });
});

describe("where programs are looked for", () => {
  it("is where macOS keeps its own alone", () => {
    const { stdout } = standInMac().run(["source deploy/host/darwin.sh", "env | grep ^PATH="]);
    expect(stdout).toBe("PATH=/usr/bin:/bin:/usr/sbin:/sbin\n");
  });
});

describe("the checks of a Mac", () => {
  const LINES = [
    "ok    macOS 13.5 or later",
    "ok    The Command Line Tools",
    "ok    The programs of macOS that Bumbo runs",
    "ok    5 GiB free on the disk of /Users",
    "ok    https://nodejs.org answers",
    "ok    https://github.com answers",
    "ok    https://registry.npmjs.org answers",
    "ok    /etc/sudoers reads /etc/sudoers.d",
    "ok    launchd answers as Bumbo expects",
    "ok    Apple's time server answers",
    "ok    Nothing of another's is in Bumbo's place",
  ];
  const READY = "This host is ready. Nothing was changed.";
  const CHECK = ["check=true", "check_host"];

  it("say `ok` of each in order, and change nothing", () => {
    const mac = standInMac();
    const { stdout, stderr, status } = mac.run(CHECK);

    expect(stdout.trimEnd().split("\n")).toEqual([...LINES, READY]);
    expect([stderr, status]).toEqual(["", 0]);
    expect(changes(mac)).toEqual([]);
  });

  it("print nothing without `--check`", () => {
    const { stdout, stderr, status } = standInMac().run(["check_host", "echo step 1"]);
    expect([stdout, stderr, status]).toEqual(["step 1\n", "", 0]);
  });

  const bumbo = (home: string, shell: string) => (mac: Mac) =>
    mac.write("ds/Users/bumbo", `UniqueID: 502\nNFSHomeDirectory:${home}\nUserShell:${shell}\n`);
  const HOME = " $HOME_OF_BUMBO";

  it.each<[string, number, string, Record<string, string>, ((mac: Mac) => void)?, string?]>([
    ["an older macOS", 0, "Software Update", { macos: "13.4.1" }],
    ["a much older macOS", 0, "Software Update", { macos: "12.7" }],
    ["no Command Line Tools", 1, "xcode-select --install", { no_tools: "1" }],
    ["Command Line Tools whose git does not run", 1, "xcode-select --install", { no_git: "1" }],
    [
      "a program that is not there",
      2,
      "/nowhere/ps",
      {},
      undefined,
      "NEEDED_PROGRAMS+=(/nowhere/ps)",
    ],
    ["a full disk", 3, "make room", { free_kib: "5242879" }],
    ["no nodejs.org", 4, "network", { down: "https://nodejs.org" }],
    ["no github.com", 5, "network", { down: "https://github.com" }],
    ["no npm registry", 6, "network", { down: "https://registry.npmjs.org" }],
    [
      "an `/etc/sudoers` that reads no directory",
      7,
      "#includedir /private/etc/sudoers.d",
      {},
      (mac) =>
        mac.write("etc/sudoers", "## #includedir /etc/sudoers.d\n#includedir /etc/other.d\n"),
    ],
    ["a launchd that does not answer", 8, "restart the Mac", { launchd_says: "1" }],
    [
      "a launchd that says another thing of a missing job",
      8,
      "send the team",
      { not_loaded_says: "3" },
    ],
    [
      "a home of another's",
      10,
      "there is no user bumbo",
      {},
      (mac) => mkdirSync(mac.paths.BUMBO_HOME),
    ],
    [
      "a user with another home",
      10,
      "its home is /Users/other one",
      {},
      bumbo("\n /Users/other one", " /bin/bash"),
    ],
    ["a user with another shell", 10, "its shell is /bin/zsh", {}, bumbo(HOME, " /bin/zsh")],
    ["users that cannot be listed", 10, "dscl", { dscl_broken: "1" }],
  ])("fail at %s alone", (_, line, way, vars, before, first = ":") => {
    const mac = standInMac();
    before?.(mac);
    if (mac.has("ds/Users/bumbo")) {
      mac.write(
        "ds/Users/bumbo",
        mac.read("ds/Users/bumbo").replace("$HOME_OF_BUMBO", mac.paths.BUMBO_HOME),
      );
    }

    const { stdout, status } = mac.run([first, ...CHECK], vars);
    const lines = stdout.trimEnd().split("\n");
    const failed = lines[line];
    expect(failed).toMatch(new RegExp(`^FAIL  ${LINES[line]?.slice(6).replaceAll(".", "\\.")}: `));
    expect(failed).toContain(way);
    expect(lines.toSpliced(line, 1)).toEqual([
      ...LINES.toSpliced(line, 1),
      "This host is not ready: 1 checks failed. Nothing was changed.",
    ]);
    expect(status).toBe(1);
    expect(changes(mac)).toEqual([]);

    const without = mac.run([first, "check_host", "echo step 1"], vars);
    expect([without.stdout, without.stderr, without.status]).toEqual(["", `${failed}\n`, 1]);
  });

  it.each([
    "#includedir /etc/sudoers.d",
    "@includedir /etc/sudoers.d",
    "#includedir /private/etc/sudoers.d",
    "@includedir /private/etc/sudoers.d",
  ])("take the line `%s`", (line) => {
    const mac = standInMac();
    mac.write("etc/sudoers", `root ALL=(ALL) ALL\n${line}\n`);
    expect(mac.run(CHECK).status).toBe(0);
  });

  it.each(["", "sntp: Exchange failed: Timeout", "1.5"])(
    "only warn when Apple's time server says %j",
    (sntp_says) => {
      const { stdout, status } = standInMac().run(CHECK, { sntp_says });
      const lines = stdout.trimEnd().split("\n");
      expect(lines[9]).toMatch(/^warn {2}Apple's time server /);
      expect(lines.at(-1)).toBe(READY);
      expect(status).toBe(0);
    },
  );

  it.each(["NFSHomeDirectory", "UserShell"])(
    "take a user without %s for one that an earlier run left unfinished",
    (missing) => {
      const mac = standInMac();
      const all = [`NFSHomeDirectory: ${mac.paths.BUMBO_HOME}`, "UserShell: /bin/bash"];
      mac.write(
        "ds/Users/bumbo",
        `${all.filter((line) => !line.startsWith(missing)).join("\n")}\n`,
      );
      expect(mac.run(CHECK).status).toBe(0);
    },
  );
});

const fromHead = (file: string) =>
  spawnSync("git", ["show", `HEAD:deploy/macos/${file}`], { encoding: "utf8" }).stdout;

describe("step 1 on a Mac", () => {
  const DONE = "1. The user bumbo, its home at 700 and its sudo rule: done\n";
  const ALREADY = DONE.replace("done", "already done");
  const RULE = "etc/sudoers.d/bumbo";
  const group = (mac: Mac) => mac.read("ds/Groups/bumbo").trim().split("\n");
  const user = (mac: Mac) => mac.read("ds/Users/bumbo").trim().split("\n");
  const attributes = (mac: Mac, id = 600) => [
    "RecordName: bumbo",
    `UniqueID: ${id}`,
    `PrimaryGroupID: ${id}`,
    "UserShell: /bin/bash",
    `NFSHomeDirectory: ${mac.paths.BUMBO_HOME}`,
    "dsAttrTypeNative:IsHidden: 1",
    "Password: *",
  ];

  it("makes the user, its home and its rule, and a second run changes nothing", () => {
    const mac = standInMac();
    expect(mac.run(["step_user"])).toEqual({ stdout: DONE, stderr: "", status: 0 });

    expect(group(mac)).toEqual(["RecordName: bumbo", "PrimaryGroupID: 600"]);
    expect(user(mac).toSorted()).toEqual(attributes(mac).toSorted());
    expect(mode(mac.paths.BUMBO_HOME)).toBe("700");
    // In one call, so that a cut leaves no home that is not the user's.
    expect(mac.asked()).toContain(`install -d -o bumbo -g bumbo -m 700 ${mac.paths.BUMBO_HOME}`);
    expect(mac.read(RULE)).toBe(fromHead("sudoers"));
    expect(mode(mac.paths.SUDO_RULE)).toBe("440");

    expect(mac.run(["step_user"])).toEqual({ stdout: ALREADY, stderr: "", status: 0 });
    expect(changes(mac)).toEqual([]);
  });

  it("takes the first id from 600 on that neither a user nor a group has", () => {
    const mac = standInMac();
    mac.write("ds/Users/one", "UniqueID: 600\n");
    mac.write("ds/Groups/two", "PrimaryGroupID: 601\n");
    mac.write("ds/Users/three", "UniqueID: 603\n");
    expect(mac.run(["step_user"]).status).toBe(0);
    expect(user(mac).toSorted()).toEqual(attributes(mac, 602).toSorted());
    expect(group(mac)).toContain("PrimaryGroupID: 602");
  });

  it("fails when every id from 600 to 699 is taken", () => {
    const mac = standInMac();
    for (let id = 600; id < 700; id++) mac.write(`ds/Groups/g${id}`, `PrimaryGroupID: ${id}\n`);
    const { stderr, status } = mac.run(["step_user"]);
    expect(stderr).toContain("600 to 699");
    expect(status).toBe(1);
    expect(mac.has("ds/Users/bumbo")).toBe(false);
  });

  it.each([
    "UniqueID",
    "PrimaryGroupID",
    "UserShell",
    "NFSHomeDirectory",
    "dsAttrTypeNative:IsHidden",
    "Password",
  ])("finishes a user without %s", (missing) => {
    const mac = standInMac();
    mac.run(["step_user"]);
    const all = user(mac);
    mac.write("ds/Users/bumbo", `${all.filter((line) => !line.startsWith(missing)).join("\n")}\n`);

    expect(mac.run(["step_user"]).stdout).toBe(DONE);
    expect(user(mac).toSorted()).toEqual(all.toSorted());
    expect(mac.run(["step_user"]).stdout).toBe(ALREADY);
  });

  it.each([
    ["no group", (mac: Mac) => rmSync(mac.at("ds/Groups/bumbo"))],
    ["a group without its id", (mac: Mac) => mac.write("ds/Groups/bumbo", "RecordName: bumbo\n")],
    [
      "a group alone",
      (mac: Mac) =>
        [mac.at("ds/Users/bumbo"), mac.paths.BUMBO_HOME].map((path) =>
          rmSync(path, { recursive: true }),
        ),
    ],
    ["no home", (mac: Mac) => rmSync(mac.paths.BUMBO_HOME, { recursive: true })],
    ["a home that others may read", (mac: Mac) => chmodSync(mac.paths.BUMBO_HOME, 0o755)],
    ["no rule", (mac: Mac) => rmSync(mac.paths.SUDO_RULE, { force: true })],
    [
      "another rule",
      (mac: Mac) => {
        rmSync(mac.paths.SUDO_RULE);
        mac.write(RULE, "another\n");
      },
    ],
    ["a rule that others may read", (mac: Mac) => chmodSync(mac.paths.SUDO_RULE, 0o644)],
  ])("finishes an install that left %s", (_, before) => {
    const mac = standInMac();
    mac.run(["step_user"]);
    before(mac);

    expect(mac.run(["step_user"]).stdout).toBe(DONE);
    expect(group(mac)).toEqual(["RecordName: bumbo", "PrimaryGroupID: 600"]);
    expect(user(mac).toSorted()).toEqual(attributes(mac).toSorted());
    expect(mode(mac.paths.BUMBO_HOME)).toBe("700");
    expect([mac.read(RULE), mode(mac.paths.SUDO_RULE)]).toEqual([fromHead("sudoers"), "440"]);
    expect(mac.run(["step_user"]).stdout).toBe(ALREADY);
  });

  it("fails when the home is there without the user, and makes neither", () => {
    const mac = standInMac();
    mkdirSync(mac.paths.BUMBO_HOME);
    const { stdout, stderr, status } = mac.run(["step_user"]);
    expect([stdout, status]).toEqual(["", 1]);
    expect(stderr).toBe(`${mac.paths.BUMBO_HOME} is there, but there is no user bumbo.\n`);
    expect(changes(mac)).toEqual([]);
  });

  it.each([
    ["home", "NFSHomeDirectory:\n /Users/other one\n", "its home is /Users/other one"],
    ["shell", "UserShell: /bin/zsh\n", "its shell is /bin/zsh"],
  ])("fails on a user with another %s, and changes nothing", (_, record, words) => {
    const mac = standInMac();
    mac.write("ds/Users/bumbo", record);
    const { stderr, status } = mac.run(["step_user"]);
    expect([stderr, status]).toEqual([
      `the user bumbo is there, but ${words}.\n`.replace("the", "The"),
      1,
    ]);
    expect(changes(mac)).toEqual([]);
  });

  it("fails on a home that is a link, or another user's", () => {
    const mac = standInMac();
    mac.run(["step_user"]);
    mac.run([`chown daniel:staff "$BUMBO_HOME"`]);
    expect(mac.run(["step_user"])).toMatchObject({
      status: 1,
      stderr: `${mac.paths.BUMBO_HOME} belongs to daniel and not to bumbo.\n`,
    });

    rmSync(mac.paths.BUMBO_HOME, { recursive: true });
    symlinkSync("/tmp", mac.paths.BUMBO_HOME);
    expect(mac.run(["step_user"])).toMatchObject({
      status: 1,
      stderr: `${mac.paths.BUMBO_HOME} is no directory.\n`,
    });
  });

  it("says what to allow Terminal when `dscl` refuses", () => {
    const { stderr, status } = standInMac().run(["step_user"], { dscl_refuses: "1" });
    expect(stderr).toContain(
      "allow Terminal under System Settings, Privacy & Security, Full Disk Access, and run this again",
    );
    expect(status).toBe(1);
  });

  it("fails, and takes no user for absent, when the users cannot be listed", () => {
    const mac = standInMac();
    expect(mac.run(["step_user"], { dscl_broken: "1" }).status).toBe(1);
    expect(changes(mac)).toEqual([]);
  });

  it("leaves the rule that is there when `visudo` does not take the new one", () => {
    const mac = standInMac();
    mac.write(RULE, "the old one\n");
    const { stderr, status } = mac.run(["step_user"], { visudo_refuses: "1" });
    expect(stderr).toContain("visudo");
    expect(status).toBe(1);
    expect(mac.read(RULE)).toBe("the old one\n");
    expect(mac.has(`${RULE}.new`)).toBe(false);
  });

  it("puts the rule back while an update is recorded as running, and step 2 then stops", () => {
    const mac = standInMac();
    mac.run(["step_user"]);
    mkdirSync(mac.at("Users/bumbo/app/state"), { recursive: true });
    mac.write("Users/bumbo/app/state/update.json", '{ "tag": "v2.0.0", "state": "running" }');
    rmSync(mac.paths.SUDO_RULE, { force: true });

    const { stdout, stderr, status } = mac.run([
      "name=v1.0.0 BUMBO=bumbo",
      "step_user",
      "step_release",
    ]);
    expect([stdout, status]).toEqual([DONE, 1]);
    expect(stderr).toContain("An update of Bumbo has not ended");
    expect(mac.read(RULE)).toBe(fromHead("sudoers"));
  });
});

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
  const CANNOT =
    "An update could not stop and start Bumbo: do not press Update, and send the team the last lines of /Library/Logs/Bumbo/supervisor.log.\n";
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
      expect([stderr, status]).toEqual([CANNOT, 1]);
      expect(mac.has(`loaded/${SUPERVISOR}`)).toBe(false);
    }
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
