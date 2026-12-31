import { execFileSync, spawnSync } from "node:child_process";
import {
  cpSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { CHOSEN, DOOR } from "../../src/door/doors.ts";
import { commit, git } from "../../src/home/git.ts";
import { createHome } from "../../src/home/home.ts";
import { openTodo } from "../../src/todo/todo.ts";
import { freshUpdate, type Update } from "../../src/updater/update.ts";
import { emptyDir, openedHome } from "../support/home.ts";

const CHECKOUT = fileURLToPath(new URL("../..", import.meta.url));
const HAND_KEPT = readFileSync(new URL("../fixtures/hand-kept-today.md", import.meta.url), "utf8");

function tracked(path: string): string {
  return readFileSync(join(CHECKOUT, path), "utf8");
}

/** What the install and the removal both hold. */
const SHARED = "deploy/shared.sh";

/** Copies what the install reads before it asks git for a tag, but for the host's own file. */
function copyInstall(checkout: string): void {
  mkdirSync(join(checkout, "deploy"));
  for (const path of ["deploy/install.sh", SHARED]) {
    cpSync(join(CHECKOUT, path), join(checkout, path));
  }
  cpSync(DOORS, join(checkout, "deploy/door"), { recursive: true });
}

/** A made-up checkout with one commit and no tag, holding the install script. */
function untaggedCheckout(): string {
  const dir = emptyDir();
  git(dir, "init", "--quiet", "--initial-branch=main");
  copyInstall(dir);
  writeFileSync(join(dir, ".nvmrc"), tracked(".nvmrc"));
  commit(dir, "a made-up commit", ["deploy", ".nvmrc"]);
  return dir;
}

const USAGE =
  "Usage: sudo ./deploy/install.sh [--import <file> | --home <archive>] [--ci] [--check]\n";

// Nothing of a git hook's is in the environment of what runs here.
const env = Object.fromEntries(
  Object.entries(process.env).filter(([name]) => !name.startsWith("GIT_")),
);

/** Runs the checkout's install script. */
function install(checkout: string, args: string[]) {
  return spawnSync("bash", [join(checkout, "deploy/install.sh"), ...args], {
    env,
    encoding: "utf8",
  });
}

/** Where the install looks for the file that holds what is one system's own. */
const HOSTS = join(CHECKOUT, "deploy/host");
const HOST_FILES = readdirSync(HOSTS);

/** What a file of `deploy/host/` gives the install and the removal, which name no system. */
const HOST_CONSTANTS = [
  "NEEDED_PROGRAMS",
  "BUMBO_HOME",
  "NODE_BUILD",
  "NODE_PIN_KEY",
  "SUM_CHECK",
  "USER_WORDS",
  "HOME_WORDS",
  "ENABLED_WORDS",
  "STARTED_WORDS",
  "JOBS_WORDS",
];
const HOST_FUNCTIONS = [
  "host_checks",
  "mode_of",
  "written_at",
  "make_user",
  "write_service",
  "service_enable",
  "service_state",
  "service_start",
  "service_stop",
  "service_restart",
  "service_started_at",
  "log_since",
  "log_name",
  "try_supervisor",
  "way_on",
  "owner_of",
  "why_not_ours",
  "removed_paths",
  "stop_jobs",
  "user_processes",
  "remove_own_parts",
  "remove_user",
  "left_by_hand",
];
/** Where the two scripts look for the file that holds what is one door's own. */
const DOORS = join(CHECKOUT, "deploy/door");

/** What a file of `deploy/door/` gives the install and the removal, which name no door. */
const DOOR_CONSTANTS = [
  "TOKEN_NAME",
  "TOKEN_PROMPT",
  "TOKEN_FORM",
  "USER_ID_PROMPT",
  "USER_ID_FORM",
  "CI_TOKEN",
  "CI_USER_ID",
  "NO_SERVER",
  "INVITE_WORDS",
  "DOOR_LEFT",
];

/** The two scripts that Daniel runs, and that name no system and no door. */
const SCRIPTS = ["deploy/install.sh", "deploy/uninstall.sh"];

/** The script's functions and the shared ones, as a shell takes them. */
function scriptFunctions(): string[] {
  const scripts = tracked(SHARED) + tracked("deploy/install.sh");
  return scripts.match(/^\w+\(\) \{$[\s\S]*?^\}$/gm) ?? [];
}

/** What a test sources before the script's functions, which call the host's. */
const SOURCE_LINUX = `source '${join(HOSTS, "linux.sh")}'`;
/** What a test sources before the steps that ask or say something of the door's. */
const SOURCE_DOOR = `source '${join(DOORS, `${CHOSEN}.sh`)}'`;

/** Runs these lines in a shell of its own, as strict as the script's. */
function shell(lines: string[], vars: Record<string, string> = {}) {
  return spawnSync("bash", ["--norc", "-eu", "-o", "pipefail", "-c", lines.join("\n")], {
    env: { ...env, ...vars },
    encoding: "utf8",
  });
}

/**
 * Runs one of the script's `bumbo_*` functions as the script's `as_bumbo` does, in a shell of its
 * own, for a made-up user whose `HOME` is `userHome`.
 */
function asBumbo(userHome: string, fn: string, args: string[], input: string | Buffer = "") {
  const [body] =
    new RegExp(`^${fn}\\(\\) \\{$[\\s\\S]*?^\\}$`, "m").exec(tracked("deploy/install.sh")) ?? [];
  if (!body) throw new Error(`deploy/install.sh has no function ${fn}`);
  return spawnSync(
    "bash",
    ["--norc", "-eu", "-o", "pipefail", "-c", `${body}\n${fn} "$@"`, fn, ...args],
    {
      env: { ...env, HOME: userHome },
      input,
      encoding: "utf8",
    },
  );
}

/**
 * Runs the script's step 2 for the release `name` in a shell of its own, on a made-up installed
 * home with these releases and `current` naming one. Nothing is run as `bumbo`: each such run is
 * only listed. `recordInBuild` is the `update.json` written while the release is built.
 */
function stepRelease(host: {
  name: string;
  releases: string[];
  current: string;
  record?: string;
  recordInBuild?: string;
}) {
  const userHome = emptyDir();
  const app = join(userHome, "app");
  const nodeBin = join(app, "runtime/node/bin");
  const bumbo = join(userHome, ".local/bin/bumbo");
  mkdirSync(nodeBin, { recursive: true });
  writeFileSync(join(nodeBin, "node"), "", { mode: 0o755 });
  for (const release of host.releases) {
    mkdirSync(join(app, "releases", release), { recursive: true });
  }
  symlinkSync(join(app, "releases", host.current), join(app, "current"));
  mkdirSync(join(userHome, ".local/bin"), { recursive: true });
  symlinkSync(join(app, "current/bin/bumbo"), bumbo);
  mkdirSync(join(app, "state"), { mode: 0o700 });
  if (host.record) writeFileSync(join(app, "state/update.json"), host.record);

  const listed = `as_bumbo() {
    if [[ $1 == bumbo_release ]]; then
      cat >/dev/null
      if [[ -n "$record_in_build" ]]; then printf %s "$record_in_build" >"$APP/state/update.json"; fi
    fi
    echo "as_bumbo $*"
  }`;
  const run = shell([SOURCE_LINUX, ...scriptFunctions(), listed, "step_release"], {
    APP: app,
    RELEASE: join(app, "releases", host.name),
    BUMBO: bumbo,
    NODE_BIN: nodeBin,
    NODE_NAME: "node",
    node_version: "24.0.0",
    node_sha256: "0".repeat(64),
    name: host.name,
    checkout: untaggedCheckout(),
    record_in_build: host.recordInBuild ?? "",
  });
  const ran = run.stdout
    .split("\n")
    .filter((line) => line.startsWith("as_bumbo "))
    .map((line) => line.split(" ").slice(1, 3).join(" "));
  return { ...run, ran };
}

/**
 * Runs the script's step 7 in a shell of its own, on a clock that only its sleeps move. The
 * self-check of the start it makes is written `checkAfter` seconds in, and from `noServerAfter`
 * seconds in the journal says that the bot is in no server.
 */
function stepStart(host: { checkAfter?: number; noServerAfter?: number }) {
  const constants = tracked("deploy/install.sh").match(/^[A-Z_]+=('[^']*'|\d+)$/gm) ?? [];
  const host7 = `
    now=0 SECONDS=0
    sleep() { now=$((now + $1)); SECONDS=$now; if ((now >= check_after)); then : >"$CHECK"; fi; }
    journalctl() { if ((now >= no_server_after)); then echo "$NO_SERVER"; fi; }
    id() { echo 999; }
    user_systemctl() { if [[ $1 == is-enabled ]]; then echo enabled; fi; }
    run_bumbo() { :; }
    as_bumbo() { echo '{ "model": true, "probe": "pass" }'; }
  `;
  const sources = [SOURCE_LINUX, SOURCE_DOOR];
  return shell([...sources, ...constants, ...scriptFunctions(), host7, "step_start"], {
    CHECK: join(emptyDir(), "selfcheck-v0.2.0.json"),
    name: "v0.2.0",
    ci: "false",
    check_after: String(host.checkAfter ?? 1_000_000),
    no_server_after: String(host.noServerAfter ?? 1_000_000),
  });
}

function modeOf(path: string): string {
  return (statSync(path).mode & 0o777).toString(8);
}

describe("deploy/pins.json", () => {
  it("pins the Node that `.nvmrc` names, with the sum of its tarball", () => {
    const { node } = JSON.parse(tracked("deploy/pins.json"));

    expect(node.version).toBe(tracked(".nvmrc").trim());
    expect(node.sha256).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe("deploy/door/chosen", () => {
  it("names the door that the engine talks through", () => {
    expect(tracked("deploy/door/chosen")).toBe(`${CHOSEN}\n`);
  });

  it.each(SCRIPTS)("names the file of deploy/door/ that %s reads", (script) => {
    const checkout = emptyDir();
    for (const file of [script, SHARED]) cpSync(join(CHECKOUT, file), join(checkout, file));
    cpSync(HOSTS, join(checkout, "deploy/host"), { recursive: true });
    mkdirSync(join(checkout, "deploy/door"));
    writeFileSync(join(checkout, "deploy/door/chosen"), "pigeon\n");
    writeFileSync(join(checkout, "deploy/door/pigeon.sh"), "echo 'a pigeon'\n");

    const { stdout } = spawnSync("bash", [join(checkout, script)], { env, encoding: "utf8" });

    expect(stdout).toBe("a pigeon\n");
  });
});

describe.each(readdirSync(DOORS).filter((file) => file.endsWith(".sh")))(
  "deploy/door/%s",
  (file) => {
    const source = `source '${join(DOORS, file)}'`;

    it("says nothing when it is read, and defines all that the two scripts ask of it", () => {
      const run = shell([
        source,
        `for name in ${DOOR_CONSTANTS.join(" ")}; do [[ -n "\${!name:-}" ]] || echo "no constant $name"; done`,
      ]);

      expect(run).toMatchObject({ stdout: "", stderr: "", status: 0 });
    });

    it("has answers for `--ci` that its own questions take", () => {
      const run = shell([
        source,
        '[[ "$CI_TOKEN" =~ $TOKEN_FORM && "$CI_USER_ID" =~ $USER_ID_FORM ]]',
      ]);

      expect(run).toMatchObject({ stdout: "", stderr: "", status: 0 });
    });
  },
);

describe("deploy/door/discord.sh", () => {
  /** What it sets this constant to. */
  const constant = (name: string) =>
    shell([`source '${join(DOORS, "discord.sh")}'`, `printf %s "$${name}"`]).stdout;

  it("asks for the bot token in the words that have Daniel reset it first", () => {
    expect(constant("TOKEN_PROMPT")).toBe(
      "Bot token (press Reset Token in the Discord developer portal first and paste the new one here only):",
    );
  });

  it("asks for Daniel's user id", () => {
    expect(constant("USER_ID_PROMPT")).toBe("Daniel's Discord user id (digits only):");
  });

  it("names the secret that the door reads its token from", () => {
    expect(DOOR.secrets).toEqual([constant("TOKEN_NAME")]);
  });

  it("looks in the log for the words the door says of a bot in no server", () => {
    expect(constant("NO_SERVER")).toBeTruthy();
    expect(tracked("src/door/discord/discord.ts")).toContain(`"${constant("NO_SERVER")}: `);
  });
});

describe.each(HOST_FILES)("deploy/host/%s", (file) => {
  it("says nothing when it is read, and defines all that the two scripts ask of it", () => {
    const { stdout, stderr, status } = shell(
      [
        'source "$host_file"',
        `for name in ${HOST_CONSTANTS.join(" ")}; do [[ -n "\${!name:-}" ]] || echo "no constant $name"; done`,
        `for name in ${HOST_FUNCTIONS.join(" ")}; do declare -F "$name" >/dev/null || echo "no function $name"; done`,
      ],
      { host_file: join(HOSTS, file) },
    );

    expect(stderr).toBe("");
    expect(stdout).toBe("");
    expect(status).toBe(0);
  });
});

describe("deploy/host/linux.sh", () => {
  it("defines nothing that the two scripts use beyond what every host's file defines", () => {
    const { stdout } = shell([
      "before=$(compgen -A function; compgen -v)",
      SOURCE_LINUX,
      'comm -13 <(sort <<<"$before") <({ compgen -A function; compgen -v; } | sort)',
    ]);
    const own = stdout
      .split("\n")
      .filter((name) => /^(\w*[a-z]\w*|[A-Z][A-Z_]+)$/.test(name) && name !== "before")
      .filter((name) => !HOST_CONSTANTS.includes(name) && !HOST_FUNCTIONS.includes(name));

    expect(own.sort()).toEqual([
      "UNIT",
      "delete_user",
      "linger_off",
      "live_units",
      "manager_runs",
      "user_systemctl",
    ]);
    for (const script of [...SCRIPTS, SHARED]) {
      const words = tracked(script).split(/\W+/);
      expect(own.filter((name) => words.includes(name))).toEqual([]);
    }
  });

  /** Runs its checks on a host that has only these programs. */
  const checks = (programs: string[]) => {
    const bin = emptyDir();
    for (const program of programs) {
      writeFileSync(join(bin, program), "#!/bin/sh\n", { mode: 0o755 });
    }
    return shell([SOURCE_LINUX, ...scriptFunctions(), `PATH='${bin}'`, "host_checks"]);
  };
  const needed = "curl git journalctl loginctl sha256sum sudo systemctl tar useradd".split(" ");

  it("finds nothing wrong with a host that has the programs the install needs", () => {
    expect(checks(needed)).toMatchObject({ stdout: "", stderr: "", status: 0 });
  });

  it.each(needed)("stops the install on a host without %s", (missing) => {
    const { stderr, status } = checks(needed.filter((program) => program !== missing));

    expect(stderr).toBe(`The install needs ${missing}, which this host does not have.\n`);
    expect(status).toBe(1);
  });

  it.each([
    ["active", "running"],
    ["activating", "waiting"],
    ["inactive", "stopped"],
    ["failed", "stopped"],
  ])("says of a service that is %s that it is %s", (said, state) => {
    // `is-active` fails for every state but the first.
    const systemctl = `user_systemctl() { echo ${said}; [[ ${said} == active ]]; }`;

    expect(shell([SOURCE_LINUX, systemctl, "service_state"])).toMatchObject({
      stdout: `${state}\n`,
      stderr: "",
      status: 0,
    });
  });
});

describe("deploy/install.sh --check", () => {
  /** Runs the checks of a made-up host, with step 1 to follow. */
  const checkHost = (checks: string, check: boolean) =>
    shell([...scriptFunctions(), `host_checks() { ${checks}; }`, "check_host", "echo step 1"], {
      check: String(check),
      failed_checks: "0",
    });
  const good = "ok 'The system is new enough'; warn 'The clock was not timed'";
  const faults = "ok One; bad Two 'do this'; ok Three; bad Four 'do that'";

  it("prints a line for each check, and ends before step 1 with a last line and exit 0", () => {
    expect(checkHost(good, true)).toMatchObject({
      stdout: [
        "ok    The system is new enough",
        "warn  The clock was not timed",
        "This host is ready. Nothing was changed.",
        "",
      ].join("\n"),
      stderr: "",
      status: 0,
    });
  });

  it("runs the checks that follow a failed one, counts them, and exits 1", () => {
    expect(checkHost(faults, true)).toMatchObject({
      stdout: [
        "ok    One",
        "FAIL  Two: do this",
        "ok    Three",
        "FAIL  Four: do that",
        "This host is not ready: 2 checks failed. Nothing was changed.",
        "",
      ].join("\n"),
      stderr: "",
      status: 1,
    });
  });

  it("is run by an install too, which prints nothing of what passed and goes on", () => {
    expect(checkHost(good, false)).toMatchObject({ stdout: "step 1\n", stderr: "", status: 0 });
  });

  it("stops an install before step 1, with the failed checks alone", () => {
    expect(checkHost(faults, false)).toMatchObject({
      stdout: "",
      stderr: "FAIL  Two: do this\nFAIL  Four: do that\n",
      status: 1,
    });
  });

  it.each([
    [true, "This host is not ready: 1 checks failed. Nothing was changed.\n"],
    [false, ""],
  ])("says what to do about a Git that does not run, with `--check` %s", (check, last) => {
    const checkout = untaggedCheckout();
    const bin = emptyDir();
    writeFileSync(join(bin, "git"), "#!/bin/sh\necho 'no tools' >&2\nexit 1\n", { mode: 0o755 });
    // The tests are no root, which this copy of the script takes them for.
    writeFileSync(
      join(checkout, "deploy/install.sh"),
      tracked("deploy/install.sh").replaceAll("((EUID == 0))", "((0 == 0))"),
    );
    mkdirSync(join(checkout, "deploy/host"));
    writeFileSync(
      join(checkout, `deploy/host/${process.platform}.sh`),
      `PATH='${bin}':$PATH\nhost_checks() { bad 'The tools' 'get them'; }\n`,
    );
    const { stdout, stderr, status } = install(checkout, check ? ["--check"] : []);

    expect([stdout + stderr, status]).toEqual([`FAIL  The tools: get them\n${last}`, 1]);
  });

  it("names each program that a Linux host has or lacks", () => {
    const bin = emptyDir();
    const needed = "curl git journalctl loginctl sha256sum sudo systemctl tar".split(" ");
    for (const program of needed) {
      writeFileSync(join(bin, program), "#!/bin/sh\n", { mode: 0o755 });
    }
    const { stdout, status } = shell(
      [SOURCE_LINUX, ...scriptFunctions(), `PATH='${bin}'`, "check_host"],
      { check: "true", failed_checks: "0" },
    );

    expect(stdout.split("\n")).toEqual([
      ...needed.map((program) => `ok    The program ${program}`),
      "FAIL  The program useradd: install it, and run this again",
      "This host is not ready: 1 checks failed. Nothing was changed.",
      "",
    ]);
    expect(status).toBe(1);
  });
});

describe("deploy/install.sh on a failure", () => {
  /** Takes the seven steps, each of them made up, of which the third is `third`. */
  const stopIn = (third: string, input = "") => {
    const steps = "user release answers home login import start".split(" ");
    const script = [
      "#!/bin/bash",
      "set -euo pipefail",
      ...scriptFunctions(),
      "way_on() { echo 'The way on.' >&2; }",
      ...steps.map((name, at) => `step_${name}() { echo ${at + 1}; }`),
      third,
      "watch_failures",
      "take_steps",
      "",
    ].join("\n");
    const file = join(emptyDir(), "install.sh");
    writeFileSync(file, script);
    const run = spawnSync("bash", [file], { env, encoding: "utf8", input });
    return { ...run, script: script.split("\n") };
  };

  it("names the step, the line and the command of one that it has no words for", () => {
    const { stdout, stderr, status, script } = stopIn(
      'step_answers() {\n  local x=made-up\n  false "$x"\n}',
    );
    const line = script.indexOf('  false "$x"') + 1;

    expect(stdout).toBe("1\n2\n");
    expect(stderr).toBe(`Stopped at step 3, line ${line}: false "$x"\nThe way on.\n`);
    expect(status).toBe(1);
  });

  it("says nothing more than its words of one that it has words for, but for the way on", () => {
    const { stderr, status } = stopIn("step_answers() { fail 'No bot token was given.'; }");

    expect(stderr).toBe("No bot token was given.\nThe way on.\n");
    expect(status).toBe(1);
  });

  it("says nothing of a command that may fail, nor of a way on after the seventh step", () => {
    const { stdout, stderr, status } = stopIn(
      "step_answers() { if ! false; then echo 3; fi; false || true; }",
    );

    expect(stdout).toBe("1\n2\n3\n4\n5\n6\n7\n");
    expect(stderr).toBe("");
    expect(status).toBe(0);
  });

  it("leaves each step the release's name, and says which step of it is taken", () => {
    const { stdout } = stopIn(
      'step_answers() { echo "$name at $at"; }\nstep_start() { echo "$name at $at"; }\nname=v1.2.3',
    );

    expect(stdout).toBe("1\n2\nv1.2.3 at 3\n4\n5\n6\nv1.2.3 at 7\n");
  });

  it("prints no token when the command that is given it fails", () => {
    const token = "a-made-up.token_1";
    const answers = scriptFunctions().find((body) => body.startsWith("step_answers()")) ?? "";
    const { stdout, stderr, status } = stopIn(
      [
        `SECRETS='${join(emptyDir(), "secrets.env")}' SETTINGS=/dev/null ci=false archive=`,
        SOURCE_DOOR,
        "as_bumbo() { cat >/dev/null; return 4; }",
        answers,
      ].join("\n"),
      `${token}\n`,
    );

    expect(stderr).toMatch(/^Stopped at step 3, line \d+: .*as_bumbo bumbo_write/m);
    expect(stdout + stderr).not.toContain(token);
    expect(status).toBe(4);
  });

  it("names the host's file when the line is one of its", () => {
    const host = join(emptyDir(), "plan9.sh");
    writeFileSync(host, "in_host() {\n  false\n}\n");
    const { stderr } = stopIn(`source '${host}'\nstep_answers() { in_host; }`);

    expect(stderr).toBe("Stopped at step 3, line 2 of plan9.sh: false\nThe way on.\n");
  });
});

describe("deploy/install.sh --home", () => {
  /** An archive of a made-up home, once `change` was made to it. */
  const archiveOf = (change: (home: string) => void = () => {}) => {
    const old = emptyDir();
    const home = join(old, "home");
    createHome(home, { soul: "You are Bumbo, a made-up voice.\n", settings: { zone: "Etc/UTC" } });
    change(home);
    const archive = join(old, "a-home.tar.gz");
    execFileSync("tar", ["-czf", archive, "-C", old, "home"]);
    return archive;
  };

  /**
   * Runs step 3 with nobody there to answer, for a user that has a bot token and, if given, a home
   * with these settings.
   */
  const stepAnswers = (archive: string, settings?: string, userHome = emptyDir()) => {
    writeFileSync(join(userHome, "secrets.env"), "DISCORD_TOKEN=x\n", { mode: 0o600 });
    if (settings !== undefined) {
      mkdirSync(join(userHome, "home/settings"), { recursive: true });
      writeFileSync(join(userHome, "home/settings/bumbo.json"), settings);
    }
    const ran = shell(
      [
        SOURCE_LINUX,
        SOURCE_DOOR,
        ...scriptFunctions(),
        'as_bumbo() { HOME="$user_home" bash --norc -eu -o pipefail -c "$(declare -f "$1")"$\'\\n\'\'"$@"\' "$1" "$@"; }',
        'BUMBO_HOME="$user_home"',
        "step_answers",
      ],
      {
        user_home: userHome,
        SECRETS: join(userHome, "secrets.env"),
        SETTINGS: join(userHome, "home/settings/bumbo.json"),
        ci: "false",
        archive,
      },
    );
    return { ...ran, userHome, home: join(userHome, "home") };
  };
  const DONE = "3. The bot token, Daniel's user id and the zone: done\n";

  it("puts the archive's home in place, and asks for nothing that its settings hold", () => {
    const { stdout, stderr, status, userHome, home } = stepAnswers(archiveOf());

    expect({ stdout, stderr, status }).toEqual({ stdout: DONE, stderr: "", status: 0 });
    expect(openedHome(home).settings.zone).toBe("Etc/UTC");
    expect(git(home, "log", "--format=%s").trim()).toBe("home: create");
    expect(git(home, "status", "--porcelain")).toBe("");
    expect(readdirSync(userHome).sort()).toEqual(["home", "secrets.env"]);
  });

  it.each([
    [".git", "home/.git"],
    ["settings/bumbo.json", "home/settings/bumbo.json"],
  ])("puts nothing in place of an archive whose home has no %s, and says so", (path, missing) => {
    const archive = archiveOf((home) => rmSync(join(home, path), { recursive: true }));

    const { stdout, stderr, status, userHome } = stepAnswers(archive);

    expect({ stdout, status }).toEqual({ stdout: "", status: 1 });
    expect(stderr).toBe(
      `The archive holds no ${missing}.\n--home: ${archive} is no archive of a home, and nothing of it was put in place.\n`,
    );
    expect(readdirSync(userHome)).toEqual(["secrets.env"]);
  });

  it("puts nothing in place of an archive that was cut short", () => {
    const archive = archiveOf();
    writeFileSync(archive, readFileSync(archive).subarray(0, -200));

    const { stderr, status, userHome } = stepAnswers(archive);

    expect(stderr).toContain(`--home: ${archive} is no archive of a home`);
    expect(status).toBe(1);
    expect(readdirSync(userHome)).toEqual(["secrets.env"]);
  });

  it("leaves a home alone that is there already, and says that the archive was not used", () => {
    const { stdout, status, home, userHome } = stepAnswers(archiveOf(), "made-up settings");

    expect(stdout).toBe(
      `--home was not used: a home is there already.\n${DONE.replace("done", "already done")}`,
    );
    expect(status).toBe(0);
    expect(readdirSync(home, { recursive: true })).toEqual(["settings", "settings/bumbo.json"]);
    expect(readFileSync(join(home, "settings/bumbo.json"), "utf8")).toBe("made-up settings");
    expect(readdirSync(userHome).sort()).toEqual(["home", "secrets.env"]);
  });

  it("goes on with the home it put in place when it is run again, and leaves it as it is", () => {
    const archive = archiveOf();
    const { userHome, home } = stepAnswers(archive);
    writeFileSync(join(home, "since.md"), "written since\n");

    const { stdout, stderr, status } = stepAnswers(archive, undefined, userHome);

    expect({ stdout, stderr, status }).toEqual({
      stdout: `--home was not used: a home is there already.\n${DONE.replace("done", "already done")}`,
      stderr: "",
      status: 0,
    });
    expect(git(home, "status", "--porcelain")).toBe("?? since.md\n");
    expect(openedHome(home).settings.zone).toBe("Etc/UTC");
  });

  it("unpacks none of the `._` files that a Mac's tar puts beside a file", () => {
    const beside = [
      "._INDEX.md",
      "settings/._bumbo.json",
      ".git/._HEAD",
      ".git/refs/heads/._main",
      ".git/objects/._pack",
    ];
    const archive = archiveOf((home) => {
      for (const path of beside) writeFileSync(join(home, path), "a made-up attribute");
    });

    const { stderr, status, home } = stepAnswers(archive);

    expect({ stderr, status }).toEqual({ stderr: "", status: 0 });
    const names = readdirSync(home, { recursive: true, encoding: "utf8" });
    expect(names.filter((name) => basename(name).startsWith("._"))).toEqual([]);
    expect(names).toContain(".git/refs/heads/main");
    execFileSync("git", ["-C", home, "fsck", "--strict"], { env, stdio: "pipe" });
    expect(git(home, "status", "--porcelain")).toBe("");
  });
});

describe("deploy/install.sh's step 5", () => {
  /** Runs step 5 with these lines in `secrets.env`, and lists what `bumbo` is asked to run. */
  const stepLogin = (secrets: string) => {
    const file = join(emptyDir(), "secrets.env");
    writeFileSync(file, secrets);
    return shell(
      [
        ...scriptFunctions(),
        'as_bumbo() { echo "$*" >>"$ran"; if [[ "$2" == login ]]; then echo in >"$ran.in"; fi; [[ -f "$ran.in" ]]; }',
        "step_login",
        'if [[ -f "$ran" ]]; then cat "$ran"; fi',
      ],
      { SECRETS: file, ci: "false", ran: join(emptyDir(), "ran") },
    );
  };
  const login = ["bumbo_claude status", "bumbo_claude login", "bumbo_claude status"];

  it.each([
    "CLAUDE_CODE_OAUTH_TOKEN=made-up-token",
    'CLAUDE_CODE_OAUTH_TOKEN="made-up-token"',
    " CLAUDE_CODE_OAUTH_TOKEN = 'made-up-token' ",
  ])("takes the line %j for the login, and prints no part of it", (line) => {
    expect(stepLogin(`DISCORD_TOKEN=x\n${line}\n`)).toMatchObject({
      stdout: "5. The Claude login: already done\n",
      stderr: "",
      status: 0,
    });
  });

  it.each([
    "",
    "CLAUDE_CODE_OAUTH_TOKEN=",
    'CLAUDE_CODE_OAUTH_TOKEN=""',
    "CLAUDE_CODE_OAUTH_TOKEN=  ",
    "# CLAUDE_CODE_OAUTH_TOKEN=made-up-token",
  ])("logs in with the line %j", (line) => {
    const { stdout } = stepLogin(`DISCORD_TOKEN=x\n${line}\n`);

    expect(stdout.trim().split("\n")).toEqual(["5. The Claude login: done", ...login]);
  });
});

describe("deploy/install.sh and the system it runs on", () => {
  /** Has the script look for the file of a system that calls itself `system`. */
  const lookFor = (system: string) =>
    shell(
      [
        ...scriptFunctions(),
        `uname() { echo ${system}; }`,
        "HOST_FILE=$(host_file)",
        "need_host",
        'echo "$HOST_FILE"',
      ],
      { checkout: CHECKOUT.replace(/\/$/, "") },
    );

  it("takes the file that is named after the system", () => {
    expect(lookFor("Linux")).toMatchObject({
      stdout: `${join(HOSTS, "linux.sh")}\n`,
      stderr: "",
      status: 0,
    });
  });

  it("stops on a system that has no file, and names it", () => {
    expect(lookFor("Plan9")).toMatchObject({
      stdout: "",
      stderr: "Bumbo does not install on this host: deploy/host/ has no file for Plan9.\n",
      status: 1,
    });
  });

  it.each([...SCRIPTS, SHARED])("%s calls no program that only some systems have", (name) => {
    const script = tracked(name);
    const words = /\b(useradd|userdel|groupdel|getent|sha256sum|shasum)\b|\bstat -|\bmv -T/g;

    expect(script.match(words) ?? []).toEqual([]);
    if (name !== SHARED) expect(script.split("\n")[0]).toBe("#!/bin/bash");
  });
});

describe("deploy/install.sh as the user bumbo", () => {
  it("reads none of that user's startup files, though its stdin is a socket as over ssh", () => {
    const userHome = emptyDir();
    writeFileSync(join(userHome, ".bashrc"), 'echo "a startup file"\necho "$PS1"\n');

    // `spawnSync` gives the shell a socket as its stdin, and sudo hands on none of root's variables.
    const { stdout, stderr, status } = shell(
      [
        ...scriptFunctions(),
        'sudo() { shift 4; env -i PATH="$PATH" HOME="$user_home" "$@"; }',
        'bumbo_says() { echo "$HOME: $*"; }',
        "as_bumbo bumbo_says two words",
      ],
      { user_home: userHome },
    );

    expect({ stdout, stderr, status }).toEqual({
      stdout: `${userHome}: two words\n`,
      stderr: "",
      status: 0,
    });
  });

  it("points `current` and the command at a release in the place of the ones that are there", () => {
    const userHome = emptyDir();
    const app = join(userHome, "app");
    const link = (name: string, target: string) =>
      expect(
        asBumbo(userHome, "bumbo_link", [name, target, dirname(process.execPath)]),
      ).toMatchObject({ stdout: "", stderr: "", status: 0 });
    for (const release of ["v0.1.0", "v0.2.0"]) {
      mkdirSync(join(app, "releases", release, "bin"), { recursive: true });
    }

    for (const release of ["v0.1.0", "v0.2.0"]) {
      link("app/current", `app/releases/${release}`);
      link(".local/bin/bumbo", "app/current/bin/bumbo");
      expect(readlinkSync(join(app, "current"))).toBe(join(app, "releases", release));
    }

    expect(readlinkSync(join(userHome, ".local/bin/bumbo"))).toBe(join(app, "current/bin/bumbo"));
    expect(readdirSync(app).sort()).toEqual(["current", "releases"]);
    expect(readdirSync(join(app, "releases/v0.1.0"))).toEqual(["bin"]);
    expect(readdirSync(join(userHome, ".local/bin"))).toEqual(["bumbo"]);
  });

  it("makes a directory for the updates' records that only its owner can look into", () => {
    const userHome = emptyDir();

    expect(asBumbo(userHome, "bumbo_state", [])).toMatchObject({ stderr: "", status: 0 });

    expect(modeOf(join(userHome, "app/state"))).toBe("700");
  });

  it("writes a private file that only its owner can read, whatever its directory gives new files", () => {
    const userHome = emptyDir();
    // As on a host whose home directories hand every new file to the group and to others.
    execFileSync("setfacl", ["--default", "--modify", "u::rwx,g::rwx,o::rx", userHome]);

    const { status, stderr } = asBumbo(
      userHome,
      "bumbo_write",
      [".config/bumbo/secrets.env", "private"],
      "DISCORD_TOKEN=a-made-up-token\n",
    );

    expect(stderr).toBe("");
    expect(status).toBe(0);
    const file = join(userHome, ".config/bumbo/secrets.env");
    expect(readFileSync(file, "utf8")).toBe("DISCORD_TOKEN=a-made-up-token\n");
    expect(modeOf(file)).toBe("600");
  });

  it("knows a home that has had its import from one that has not", () => {
    const userHome = emptyDir();
    const home = join(userHome, "home");
    mkdirSync(home);
    createHome(home, { soul: "You are Bumbo, a made-up voice.\n", settings: {} });

    expect(asBumbo(userHome, "bumbo_imported", []).status).toBe(1);

    openTodo(openedHome(home), () => new Date("2026-12-29T03:00:00Z")).import(HAND_KEPT);

    expect(asBumbo(userHome, "bumbo_imported", [])).toMatchObject({ status: 0, stderr: "" });
  });
});

describe("deploy/install.sh's step 2", () => {
  const record = (state: Update["state"]) => {
    const begun = freshUpdate({
      tag: "v0.2.0",
      commit: "0".repeat(40),
      from: "v0.1.0",
      skipModelCheck: false,
      updateId: "a-made-up-update",
      attemptId: "a-made-up-attempt",
      at: new Date("2026-12-29T03:00:00Z"),
    });
    // A reason that quotes the words of a running update is not one.
    const reason = state === "failed" ? 'It said "state": "running".' : null;
    return `${JSON.stringify({ ...begun, state, reason }, null, 2)}\n`;
  };

  it("changes nothing where the release is already the one that runs", () => {
    const { ran, stdout, status } = stepRelease({
      name: "v0.2.0",
      releases: ["v0.2.0"],
      current: "v0.2.0",
    });

    expect(ran).toEqual([]);
    expect(stdout.trim()).toBe("2. Node 24.0.0 and the release v0.2.0: already done");
    expect(status).toBe(0);
  });

  it.each([
    ["v0.1.0", "v0.2.0"],
    ["v0.9.0", "v0.10.0"],
  ])("leaves a later release running, and says so: %s under %s", (name, current) => {
    const { ran, stdout, stderr, status } = stepRelease({
      name,
      releases: [name, current],
      current,
    });

    expect(ran).toEqual([]);
    expect(stderr).toContain(`names a later release than ${name}`);
    expect(stdout).toBe("");
    expect(status).toBe(1);
  });

  it("moves nothing while an update has not ended", () => {
    const { ran, stderr, status } = stepRelease({
      name: "v0.1.0",
      releases: ["v0.1.0", "v0.2.0"],
      current: "v0.2.0",
      record: record("running"),
    });

    expect(ran).toEqual([]);
    expect(stderr).toContain("An update of Bumbo has not ended");
    expect(status).toBe(1);
  });

  it("does not move `current` under an update that began while it built", () => {
    const { ran, stderr, status } = stepRelease({
      name: "v0.2.0",
      releases: ["v0.1.0"],
      current: "v0.1.0",
      recordInBuild: record("running"),
    });

    expect(ran).toEqual(["bumbo_release v0.2.0"]);
    expect(stderr).toContain("An update of Bumbo has not ended");
    expect(status).toBe(1);
  });

  it("builds a release that an update left half built before it points at it", () => {
    const { ran, status } = stepRelease({
      name: "v0.2.0",
      releases: ["v0.1.0", "v0.2.0"],
      current: "v0.1.0",
      record: record("failed"),
    });

    expect(ran).toEqual([
      "bumbo_release v0.2.0",
      "bumbo_link app/current",
      "bumbo_link .local/bin/bumbo",
      "bumbo_state",
    ]);
    expect(status).toBe(0);
  });

  it("puts a release it has built in the place of a half built one", () => {
    const userHome = emptyDir();
    const release = join(userHome, "app/releases/v0.2.0");
    mkdirSync(release, { recursive: true });
    writeFileSync(join(release, "left-by-an-update"), "");
    // A Node whose `npm ci` and fetch succeed and do nothing.
    const nodeBin = emptyDir();
    for (const program of ["node", "npm"]) {
      writeFileSync(join(nodeBin, program), "#!/bin/sh\n", { mode: 0o755 });
    }
    const checkout = untaggedCheckout();

    const { status, stderr } = asBumbo(
      userHome,
      "bumbo_release",
      ["v0.2.0", nodeBin],
      execFileSync("git", ["-C", checkout, "archive", "HEAD"], { env }),
    );

    expect(stderr).toBe("");
    expect(status).toBe(0);
    expect(readdirSync(release).sort()).toEqual([".nvmrc", "deploy"]);
    expect(readdirSync(join(userHome, "app/releases"))).toEqual(["v0.2.0"]);
  });
});

describe("deploy/install.sh on a self-check's file", () => {
  // A file as the engine writes it: two spaces deep, a line a key.
  const file = (found: { model: boolean; probe: string; detail: string }) =>
    `${JSON.stringify({ tag: "v0.0.1", attemptId: "a-made-up-attempt", at: "2026-12-29T03:00:00.000Z", door: true, ...found }, null, 2)}\n`;
  const passed = (found: { model: boolean; probe: string; detail: string }) =>
    asBumbo(emptyDir(), "passed", [file(found)]).status === 0;

  it("takes one whose model answered and whose harness is safe as passed", () => {
    expect(passed({ model: true, probe: "pass", detail: "" })).toBe(true);
  });

  it("takes one whose model did not answer, or whose harness is unsafe, as not passed", () => {
    expect(passed({ model: false, probe: "skipped", detail: "The model did not answer." })).toBe(
      false,
    );
    expect(passed({ model: true, probe: "fail", detail: "The harness ran a command." })).toBe(
      false,
    );
  });

  it("takes one that names its update as it takes one that does not", () => {
    const found = { updateId: "a-made-up-update", model: true, probe: "pass", detail: "" };

    expect(passed(found)).toBe(true);
  });

  it("is not told that it passed by the words of a failure", () => {
    const detail = 'It said "model": true and "probe": "pass", and neither was so.';

    expect(passed({ model: false, probe: "skipped", detail })).toBe(false);
  });
});

// None of these gets past the script's check of who runs it; as root the one with a tagged HEAD
// would.
describe.skipIf(process.getuid?.() === 0)("deploy/install.sh", () => {
  it("says what git says of a checkout that is none, and not that a tag is missing", () => {
    const dir = emptyDir();
    copyInstall(dir);

    const { status, stdout, stderr } = install(dir, []);

    expect(stderr).toContain("not a git repository");
    expect(stderr).not.toContain("HEAD is no release tag");
    expect(stdout).toBe("");
    expect(status).not.toBe(0);
  });

  it("refuses a HEAD that is no release tag, naming how the tag is looked for", () => {
    const { status, stdout, stderr } = install(untaggedCheckout(), []);

    expect(stderr).toContain("git describe --tags --exact-match");
    expect(stdout).toBe("");
    expect(status).toBe(1);
  });

  it("names a tagged HEAD's release, and then asks to be run as root", () => {
    const checkout = untaggedCheckout();
    git(checkout, "tag", "v0.0.1");

    const { status, stdout, stderr } = install(checkout, []);

    expect(stderr.trim()).toBe("Run it as root: sudo ./deploy/install.sh");
    expect(stdout).toBe("");
    expect(status).toBe(1);
  });

  it("answers an option it does not know with its usage", () => {
    const { status, stderr } = install(untaggedCheckout(), ["--force"]);

    expect(stderr).toBe(USAGE);
    expect(status).toBe(2);
  });

  it.each([
    [["--home"]],
    [["--home", ""]],
    [["--home", "a-home.tar.gz", "--import", "a-list.md"]],
    [["--import", "a-list.md", "--home", "a-home.tar.gz"]],
  ])("answers %j with its usage", (args) => {
    expect(install(untaggedCheckout(), args)).toMatchObject({
      stdout: "",
      stderr: USAGE,
      status: 2,
    });
  });
});

describe("deploy/install.sh's step 7", () => {
  it.each([
    ["from the start it made", { checkAfter: 420 }],
    ["anew once it has said how to invite the bot", { noServerAfter: 400, checkAfter: 820 }],
  ])("waits 8 minutes for the self-check %s", (_name, host) => {
    const { stdout, stderr, status } = stepStart(host);

    expect(stderr).toBe("");
    expect(stdout).toContain("7. bumbo.service enabled and started, and its self-check: done");
    expect(status).toBe(0);
  });

  it("gives up on a self-check that never comes, and says after how long", () => {
    const { stderr, status } = stepStart({});

    expect(stderr).toContain("No self-check of v0.2.0 after 8 minutes");
    expect(status).toBe(1);
  });
});
