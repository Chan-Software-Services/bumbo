// The whole Mac install, in the container that `run.sh` starts, as its root.
// Each part goes on from where the one before it left the container, so none runs after a failure.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, readlinkSync, rmSync, writeFileSync } from "node:fs";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";

const CHECKOUT = "/Users/owner/bumbo";
const NODE = "/opt/stand-in/node/bin/node";
const APP = "/Users/bumbo/app";
const SERVICE = "com.chan-software-services.bumbo";
const SUPERVISOR = `${SERVICE}.supervisor`;
const SERVICE_PLIST = `/Library/LaunchDaemons/${SERVICE}.plist`;
const SUPERVISOR_PLIST = `/Library/Bumbo/${SUPERVISOR}.plist`;
const RULE = "/etc/sudoers.d/bumbo";
const LOGS = "/Library/Logs/Bumbo";

interface Ran {
  code: number | null;
  /** What it wrote to its output and to its error output, together. */
  said: string;
}

/** How long one program may take, in ms, so that a run that hangs still shows what it said. */
const LONGEST = 10 * 60_000;

function run(command: string, ...args: string[]): Ran {
  const { status, stdout, error } = spawnSync(
    "/bin/bash",
    ["-c", 'exec "$@" 2>&1', "bash", command, ...args],
    {
      cwd: CHECKOUT,
      encoding: "utf8",
      maxBuffer: 1 << 28,
      timeout: LONGEST,
      killSignal: "SIGKILL",
    },
  );
  if (error) throw new Error(`${command} ${args.join(" ")}: ${error.message}\n${stdout}`);
  return { code: status, said: stdout };
}

/** That an install found each of its five steps with a line of its own already done. */
function assertAllAlreadyDone(said: string): void {
  assert.equal(said.match(/^\d\. .*: already done$/gm)?.length, 5, said);
}

/** Runs a program that has to succeed, and returns what it said. */
function ok(command: string, ...args: string[]): string {
  const { code, said } = run(command, ...args);
  assert.equal(code, 0, `${command} ${args.join(" ")} ended with ${code}:\n${said}`);
  return said;
}

/** Runs one of the deploy scripts as the administrator of a Mac does. */
const deploy = (script: "install" | "uninstall", ...args: string[]): Ran =>
  run("sudo", "-u", "owner", "-H", "--", "sudo", `./deploy/${script}.sh`, ...args);

/** Every file and every user of the container, one on each line. */
function everything({ times }: { times: boolean }): string[] {
  const files = ok(
    "/usr/bin/find",
    "/",
    "-xdev",
    "(",
    "-path",
    "/proc",
    "-o",
    "-path",
    "/sys",
    "-o",
    "-path",
    "/dev",
    "-o",
    "-path",
    "/run",
    ")",
    "-prune",
    "-o",
    "-type",
    "d",
    "-printf",
    "%p %y %m %U:%G\\n",
    "-o",
    "-printf",
    `%p %y %m %U:%G %s %l${times ? " %T@" : ""}\\n`,
  );
  return [...files.split("\n"), ...ok("/bin/cat", "/etc/passwd", "/etc/group").split("\n")].sort();
}

/** The lines that only one of the lists has. */
function changes(before: string[], after: string[]): string[] {
  const [old, now] = [new Set(before), new Set(after)];
  return [
    ...before.filter((line) => !now.has(line)).map((line) => `- ${line}`),
    ...after.filter((line) => !old.has(line)).map((line) => `+ ${line}`),
  ];
}

/**
 * What the removal left otherwise than it was. npm keeps a cache of Node's in the system's temporary
 * directory, which is the system's to clear.
 */
const leftBehind = (before: string[]): string[] =>
  changes(before, everything({ times: false })).filter(
    (line) => !/^\+ \/tmp\/node-compile-cache[ /]/.test(line),
  );

/** Runs a program as the user `bumbo`, from a login shell as an administrator would. */
const asBumbo = (...args: string[]): Ran => run("sudo", "-iu", "bumbo", ...args);
const bumbo = (...args: string[]): Ran => asBumbo("/Users/bumbo/.local/bin/bumbo", ...args);

function bumboOk(...args: string[]): string {
  const { code, said } = bumbo(...args);
  assert.equal(code, 0, `bumbo ${args.join(" ")} ended with ${code}:\n${said}`);
  return said;
}

const loaded = (label: string) => run("launchctl", "print", `system/${label}`).code === 0;

/** The id of the job's process, when it has one. */
function processOf(label: string): number | undefined {
  const pid = /pid = (\d+)/.exec(run("launchctl", "print", `system/${label}`).said)?.[1];
  return pid && pid !== "0" ? Number(pid) : undefined;
}

const log = (name: "service" | "supervisor") => {
  const file = `${LOGS}/${name}.log`;
  return existsSync(file) ? readFileSync(file, "utf8") : "";
};

async function until<T>(
  what: string,
  seconds: number,
  look: () => T | undefined | false,
): Promise<T> {
  for (const end = Date.now() + seconds * 1000; Date.now() < end; await sleep(250)) {
    const seen = look();
    if (seen) return seen;
  }
  throw new Error(`Not within ${seconds} seconds: ${what}`);
}

const mode = (file: string) => ok("/opt/stand-in/ubuntu/stat", "-c", "%a %U:%G", file).trim();
const release = () => readlinkSync(`${APP}/current`).replace(`${APP}/releases/`, "");
const short = () => ok("sudo", "-u", "owner", "git", "rev-parse", "--short", "HEAD").trim();

interface Recorded {
  state: string;
  step: string;
  db: string;
  reason?: string;
}
const update = (): Recorded => JSON.parse(readFileSync(`${APP}/state/update.json`, "utf8"));

/** Records the update to a made-up tag as begun, with the tag's clone where its first step has it. */
function begin(tag: string): void {
  const clone = `${APP}/releases/${tag}`;
  rmSync("/tmp/clone", { recursive: true, force: true });
  ok(
    "sudo",
    "-u",
    "owner",
    "git",
    "clone",
    "--quiet",
    "--no-hardlinks",
    "--branch",
    tag,
    CHECKOUT,
    "/tmp/clone",
  );
  rmSync(clone, { recursive: true, force: true });
  ok("/bin/mv", "/tmp/clone", clone);
  ok("/bin/chown", "-R", "bumbo:bumbo", clone);
  const commit = ok("sudo", "-u", "owner", "git", "rev-parse", `${tag}^{commit}`).trim();
  const { code, said } = asBumbo(NODE, `${APP}/current/test/macos/begin.ts`, tag, commit);
  assert.equal(code, 0, said);
}

/** After an update, whichever way it ended, the service runs on and the supervisor has gone. */
async function onlyTheServiceIsLoaded(): Promise<void> {
  await until("the supervisor is unloaded", 30, () => !loaded(SUPERVISOR));
  assert.ok(loaded(SERVICE));
}

/** Whether the database has the table: asked only while the service is stopped, which holds it alone. */
const hasTable = (name: string) =>
  ok(
    NODE,
    "--eval",
    `const db = new (require("node:sqlite").DatabaseSync)("/Users/bumbo/home/store/bumbo.db", { readOnly: true });
     console.log(db.prepare("SELECT count(*) AS n FROM sqlite_master WHERE name = ?").get("${name}").n)`,
  ).trim() === "1";

const INSTALL = `${CHECKOUT}/deploy/install.sh`;

/** Runs the install and kills it, as a power cut would, right after one of its steps. */
function installCutAfter(step: number): void {
  const script = readFileSync(INSTALL, "utf8");
  const call = '    "step_$taken"\n';
  assert.equal(script.split(call).length, 2, "the line that takes a step is there once");
  writeFileSync(
    INSTALL,
    script.replace(call, () => `${call}    ((at != ${step})) || kill -KILL $$\n`),
  );
  try {
    const { code, said } = deploy("install", "--ci");
    assert.notEqual(code, 0, said);
    assert.match(said, new RegExp(`^${step}\\. `, "m"));
    assert.doesNotMatch(said, new RegExp(`^${step + 1}\\. `, "m"));
  } finally {
    writeFileSync(INSTALL, script);
  }
}

let failed = false;
function part(name: string, body: () => void | Promise<void>): void {
  test(name, async (t) => {
    if (failed) return t.skip("a part before it failed");
    failed = true;
    await body();
    failed = false;
  });
}

if (process.env.BUMBO_PART === "mac") {
  part("the bash of every script is a Mac's", () => {
    assert.match(ok("/bin/bash", "--version"), /version 3\.2\./);
    assert.match(ok("/usr/bin/env", "bash", "--version"), /version 3\.2\./);
  });

  part("a stand-in refuses a form it does not know", () => {
    // `curl` is not among them: what it does not know goes to the real one.
    for (const [command = "", ...args] of [
      ["caffeinate", "-t", "5"],
      ["date", "-d", "@0", "+%s"],
      ["dscl", ".", "-search", "/Users", "UniqueID", "501"],
      ["launchctl", "load", SERVICE_PLIST],
      ["sntp", "-S", "time.apple.com"],
      ["stat", "-c", "%a", "/"],
      ["sw_vers", "--unknown"],
      ["sysctl", "-a"],
      ["uname", "-a"],
      ["xcode-select", "--install"],
    ]) {
      assert.equal(run(command, ...args).code, 64, command);
    }
  });

  part("--check says the host is ready, and changes nothing", () => {
    const before = everything({ times: true });
    const { code, said } = deploy("install", "--check");
    assert.equal(code, 0, said);
    console.log(said);
    assert.deepEqual(changes(before, everything({ times: true })), []);
  });

  const clean = everything({ times: false });

  part("install.sh --ci puts Bumbo in as the spec says", () => {
    const { code, said } = deploy("install", "--ci");
    console.log(said);
    assert.equal(code, 0, said);
    assert.match(ok("/usr/bin/id", "bumbo"), /^uid=600\(bumbo\) gid=600\(bumbo\)/);
    const record = ok("dscl", ".", "-read", "/Users/bumbo");
    assert.match(record, /NFSHomeDirectory: \/Users\/bumbo\n/);
    assert.match(record, /IsHidden: 1\n/);
    assert.match(record, /UserShell: \/bin\/bash\n/);
    assert.match(record, /Password: \*\n/);

    assert.equal(release(), `ci-${short()}`);
    ok(
      "/bin/bash",
      "-c",
      `rm -rf /tmp/archive && mkdir /tmp/archive && git -c safe.directory='*' archive HEAD | tar -x -C /tmp/archive`,
    );
    ok(
      "/usr/bin/diff",
      "--recursive",
      "--exclude=node_modules",
      "--exclude=vendor",
      "/tmp/archive",
      `${APP}/current/`,
    );
    rmSync("/tmp/archive", { recursive: true });
    ok("/usr/bin/test", "-x", `${APP}/current/node_modules/.bin/claude`);
    ok("/usr/bin/test", "-x", `${APP}/current/vendor/opencode/opencode`);

    assert.equal(mode("/Users/bumbo"), "700 bumbo:bumbo");
    assert.equal(mode("/Users/bumbo/.config/bumbo/secrets.env"), "600 bumbo:bumbo");
    assert.equal(mode(SERVICE_PLIST), "644 root:wheel");
    assert.equal(mode("/Library/Bumbo"), "755 root:wheel");
    assert.equal(mode(SUPERVISOR_PLIST), "644 root:wheel");
    assert.equal(mode(RULE), "440 root:wheel");
    assert.equal(mode(LOGS), "755 root:wheel");
    assert.equal(mode(`${LOGS}/service.log`), "600 bumbo:bumbo");
    assert.equal(mode(`${LOGS}/supervisor.log`), "600 bumbo:bumbo");
    ok("/usr/bin/cmp", `deploy/macos/${SERVICE}.plist`, SERVICE_PLIST);
    ok("/usr/bin/cmp", `deploy/macos/${SUPERVISOR}.plist`, SUPERVISOR_PLIST);
    ok("/usr/bin/cmp", "deploy/macos/sudoers", RULE);
    assert.ok(!loaded(SERVICE));
  });

  part("bumbo doctor finds nothing wrong", () => {
    const lines = bumboOk("doctor").trim().split("\n");
    assert.deepEqual(
      lines.filter((line) => !line.startsWith("ok ")),
      [],
    );
  });

  part("a second run changes nothing", () => {
    const before = everything({ times: true });
    const { code, said } = deploy("install", "--ci");
    assert.equal(code, 0, said);
    assertAllAlreadyDone(said);
    assert.deepEqual(changes(before, everything({ times: true })), []);
  });

  part("the service runs as bumbo, logs its failed login, and is started again", async () => {
    bumboOk("service", "start");
    const first = await until("the job has a process", 5, () => processOf(SERVICE));
    assert.equal(ok("/bin/ps", "-o", "user=", "-p", String(first)).trim(), "bumbo");
    await until("the login fails", 60, () =>
      /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?Z.* Discord login failed: /m.test(log("service")),
    );
    await until("the job is started again", 60, () => {
      const now = processOf(SERVICE);
      return now !== undefined && now !== first;
    });
  });

  part("bumbo service stop unloads the service for good", async () => {
    bumboOk("service", "stop");
    assert.ok(!loaded(SERVICE));
    await sleep(40_000);
    assert.ok(!loaded(SERVICE));
  });

  part("the sudo rule lets bumbo run its five commands and no other", () => {
    const allowed = [
      ["bootstrap", "system", SERVICE_PLIST],
      ["bootout", `system/${SERVICE}`],
      ["kill", "SIGKILL", `system/${SERVICE}`],
      ["bootstrap", "system", SUPERVISOR_PLIST],
      ["bootout", `system/${SUPERVISOR}`],
    ];
    for (const args of allowed) {
      assert.equal(asBumbo("sudo", "-n", "-l", "/bin/launchctl", ...args).code, 0, args.join(" "));
    }
    // Run too, on jobs that are not loaded: launchd answers, and not `sudo`.
    assert.equal(asBumbo("sudo", "-n", "/bin/launchctl", "bootout", `system/${SERVICE}`).code, 3);
    for (const args of [
      ["list"],
      ["print", `system/${SERVICE}`],
      ["enable", `system/${SERVICE}`],
      ["bootstrap", "system", "/tmp/other.plist"],
      ["bootout", "system/com.apple.other"],
      ["kill", "SIGTERM", `system/${SERVICE}`],
    ]) {
      const { code, said } = asBumbo("sudo", "-n", "/bin/launchctl", ...args);
      assert.equal(code, 1, args.join(" "));
      assert.match(said, /a password is required|not allowed/);
    }
    assert.equal(asBumbo("sudo", "-n", "/bin/ls").code, 1);
  });

  part("a supervisor with no update recorded says so and unloads itself", async () => {
    ok("/bin/ln", "-sfn", readlinkSync(`${APP}/current`), `${APP}/supervisor`);
    ok("launchctl", "bootstrap", "system", SUPERVISOR_PLIST);
    await until("the supervisor is unloaded", 30, () => !loaded(SUPERVISOR));
    assert.match(log("supervisor"), /records no update/);
  });

  part("an update whose self-check passes ends as checked on the new release", async () => {
    bumboOk("service", "start");
    begin("v99.0.0");
    console.log(bumboOk("update", "v99.0.0"));
    assert.equal(update().state, "checked");
    assert.equal(release(), "v99.0.0");
    await onlyTheServiceIsLoaded();
  });

  part(
    "what a killed engine started in a group of its own is ended when it starts again",
    async () => {
      const leftovers = () =>
        run("/usr/bin/pgrep", "-u", "bumbo", "-x", "sleep").said.trim().split("\n");
      const engine = processOf(SERVICE);
      assert.ok(engine);
      const [old = ""] = leftovers();
      assert.match(old, /^\d+$/);
      process.kill(engine, "SIGKILL");
      await until("the old program is ended and a new one runs", 60, () => {
        const now = leftovers();
        return processOf(SERVICE) !== engine && now.length === 1 && now[0] !== "" && now[0] !== old;
      });
    },
  );

  part(
    "an update whose self-check fails ends as failed on the old release and database",
    async () => {
      begin("v99.0.1");
      const { code, said } = bumbo("update", "v99.0.1");
      console.log(said);
      assert.equal(code, 1, said);
      assert.match(said, /the update to v99\.0\.1 failed: /);
      assert.equal(update().state, "failed");
      assert.equal(release(), "v99.0.0");
      assert.match(log("service"), /The made-up release spoiled the database\./);
      await onlyTheServiceIsLoaded();
      bumboOk("service", "stop");
      assert.ok(!hasTable("spoiled"));
      bumboOk("service", "start");
    },
  );

  part(
    "a run of the install puts the sudo rule back under an update, which then ends",
    async () => {
      begin("v99.0.2");
      rmSync(RULE);
      const { code, said } = deploy("install", "--ci");
      assert.notEqual(code, 0, said);
      assert.match(said, /^1\. .*: done$/m);
      assert.match(said, /An update of Bumbo has not ended/);
      assert.doesNotMatch(said, /^2\. /m);
      ok("/usr/bin/cmp", "deploy/macos/sudoers", RULE);
      assert.equal(mode(RULE), "440 root:wheel");
      console.log(bumboOk("update", "v99.0.2"));
      assert.equal(update().state, "checked");
      assert.equal(release(), "v99.0.2");
      await onlyTheServiceIsLoaded();
    },
  );

  part(
    "a supervisor whose sudo is refused fails the update before it stops the service",
    async () => {
      // What is left of the rule starts the supervisor and lets it unload itself, and no more.
      const rule = readFileSync(RULE, "utf8");
      const left = rule
        .split("\n")
        .filter((line) => !line.startsWith("bumbo ") || line.includes("supervisor"));
      assert.equal(left.filter((line) => line.startsWith("bumbo ")).length, 2);
      writeFileSync(RULE, left.join("\n"));
      const before = processOf(SERVICE);
      begin("v99.0.1");
      const { code, said } = bumbo("update", "v99.0.1");
      console.log(said);
      assert.equal(code, 1, said);
      assert.equal(update().state, "failed");
      assert.equal(update().db, "untouched");
      assert.match(said, /step 3-stop: sudo -n exited 1: sudo: a password is required/);
      assert.equal(release(), "v99.0.2");
      assert.equal(processOf(SERVICE), before);
      await onlyTheServiceIsLoaded();
      writeFileSync(RULE, rule);
    },
  );

  part("uninstall.sh saves the home and leaves the host as it was", () => {
    const { code, said } = deploy("uninstall", "--save-home", "/home.tar.gz", "--yes");
    console.log(said);
    assert.equal(code, 0, said);
    assert.match(said, /\nBumbo is off this host\.\s*$/);
    const files = ok("tar", "-tzf", "/home.tar.gz").split("\n");
    assert.ok(files.includes("home/.git/HEAD") && files.includes("home/settings/bumbo.json"));
    assert.match(mode("/home.tar.gz"), /^600 owner:/);
    assert.deepEqual(
      leftBehind(clean).filter((line) => !line.startsWith("+ /home.tar.gz ")),
      [],
    );

    const gone = everything({ times: true });
    const again = deploy("uninstall", "--yes");
    assert.equal(again.code, 0, again.said);
    assert.match(again.said, /already gone/);
    assert.deepEqual(changes(gone, everything({ times: true })), []);
  });

  for (const step of [1, 2, 3, 4, 5, 6, 7]) {
    part(`an install cut after step ${step} is taken out, and is finished by the next run`, () => {
      const before = everything({ times: false });
      installCutAfter(step);
      const removal = deploy("uninstall", "--delete-home", "--yes");
      assert.equal(removal.code, 0, removal.said);
      assert.deepEqual(leftBehind(before), []);

      installCutAfter(step);
      const next = deploy("install", "--ci");
      assert.equal(next.code, 0, next.said);
      bumboOk("doctor");
      const again = deploy("install", "--ci");
      assert.equal(again.code, 0, again.said);
      assertAllAlreadyDone(again.said);
      const last = deploy("uninstall", "--delete-home", "--yes");
      assert.equal(last.code, 0, last.said);
      assert.deepEqual(leftBehind(before), []);
    });
  }
}

if (process.env.BUMBO_PART === "home") {
  part("install.sh --home puts a saved home in place on another host", () => {
    const { code, said } = deploy("install", "--ci", "--home", "/home.tar.gz");
    console.log(said);
    assert.equal(code, 0, said);
    ok("/bin/mkdir", "/tmp/saved");
    ok("tar", "-xzf", "/home.tar.gz", "-C", "/tmp/saved");
    ok("/usr/bin/diff", "--recursive", "/tmp/saved/home", "/Users/bumbo/home");
    assert.equal(mode("/Users/bumbo"), "700 bumbo:bumbo");
    assert.equal(ok("/usr/bin/find", "/Users/bumbo", "!", "-user", "bumbo"), "");
    bumboOk("doctor");
  });
}
