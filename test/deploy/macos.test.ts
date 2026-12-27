// The checks and step 1 of `deploy/host/darwin.sh`, run on stand-ins for the programs of a Mac.
import { chmodSync, mkdirSync, rmSync, symlinkSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { changes, fromHead, type Mac, mode, standInMac } from "../support/mac.ts";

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
    [
      "a home that is root's still",
      (mac: Mac) => {
        chmodSync(mac.paths.BUMBO_HOME, 0o755);
        mac.run(['chown root:wheel "$BUMBO_HOME"']);
      },
    ],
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
    expect([stderr, status]).toEqual([`The user bumbo is there, but ${words}.\n`, 1]);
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

    // Only an empty one of root's is what a cut leaves.
    mac.run(['chown root:wheel "$BUMBO_HOME"']);
    mac.write("Users/bumbo/a-file", "");
    expect(mac.run(["step_user"])).toMatchObject({
      status: 1,
      stderr: `${mac.paths.BUMBO_HOME} belongs to root and not to bumbo.\n`,
    });
    expect(mac.has("Users/bumbo/a-file")).toBe(true);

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
