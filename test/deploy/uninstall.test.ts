// `deploy/uninstall.sh`, run on a made-up host of each system: stand-ins for its programs, and its
// files under one directory.
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { emptyDir } from "../support/home.ts";
import { standInLinux } from "../support/linux.ts";
import { mode, SERVICE, SUPERVISOR, standInMac } from "../support/mac.ts";
import { type Host, uninstall } from "../support/uninstall.ts";

const CHECKOUT = fileURLToPath(new URL("../..", import.meta.url));
const tracked = (path: string) => readFileSync(join(CHECKOUT, path), "utf8");

const USAGE = "Usage: sudo ./deploy/uninstall.sh [--save-home <file> | --delete-home] [--yes]\n";
const LAST = "Bumbo is off this host.";
const AGAIN = "Nothing was deleted. `sudo ./deploy/install.sh` starts Bumbo again.\n";

/** What the tests ask of a made-up host, whichever system it has. */
interface Made {
  host: Host;
  at(path: string): string;
  write(path: string, text: string): void;
  read(path: string): string;
  has(path: string): boolean;
  own(path: string, user: string): void;
}

const madeMac = () => {
  const mac = standInMac();
  const own = (path: string, user: string) =>
    mac.write(`owners/${path.replaceAll("/", "_")}`, `${user}\n`);
  return { ...mac, own };
};

/** The release, as step 2 leaves it in the user's home. */
const release = ({ host }: Made) => {
  const home = host.paths.BUMBO_HOME as string;
  mkdirSync(join(home, "app/releases/v0.2.0"), { recursive: true });
  mkdirSync(join(home, "app/state"));
  symlinkSync(join(home, "app/releases/v0.2.0"), join(home, "app/current"));
};

/** The secrets of step 3. */
const secrets = ({ host }: Made) => {
  const home = host.paths.BUMBO_HOME as string;
  mkdirSync(join(home, ".config/bumbo"), { recursive: true });
  writeFileSync(join(home, ".config/bumbo/secrets.env"), "DISCORD_TOKEN=a-made-up-token\n");
};

/** The records, as step 4 makes them. */
const records = ({ host }: Made) => {
  const home = join(host.paths.BUMBO_HOME as string, "home");
  mkdirSync(join(home, ".git"), { recursive: true });
  writeFileSync(join(home, ".git/HEAD"), "ref: refs/heads/main\n");
  mkdirSync(join(home, "settings"));
  writeFileSync(join(home, "settings/bumbo.json"), "{}\n");
  writeFileSync(join(home, "soul.md"), "You are Bumbo, a made-up voice.\n");
};

/** The login that step 5 has Claude Code write. */
const login = ({ host }: Made) => {
  const claude = join(host.paths.BUMBO_HOME as string, ".claude");
  mkdirSync(claude);
  writeFileSync(join(claude, ".credentials.json"), "{}\n");
};

/** A to-do that step 6 brings into the records. */
const todos = ({ host }: Made) => {
  const imported = join(host.paths.BUMBO_HOME as string, "home/todos");
  mkdirSync(imported);
  writeFileSync(join(imported, "a-made-up-one.md"), "A made-up to-do.\n");
};

type Step<T extends Made> = [what: string, does: (made: T) => void];

const MAC_STEPS: Step<ReturnType<typeof madeMac>>[] = [
  ["the group", (mac) => mac.run(["dscl . -create /Groups/bumbo"])],
  ["a user without its attributes", (mac) => mac.run(["dscl . -create /Users/bumbo"])],
  ["the user", (mac) => mac.run(["make_records"])],
  ["an empty home that is not yet the user's", (mac) => mkdirSync(mac.paths.BUMBO_HOME)],
  ["the home of the user", (mac) => mac.run(["make_home"])],
  ["a draft of the sudo rule", (mac) => mac.write("etc/sudoers.d/bumbo.new", "a draft\n")],
  ["step 1", (mac) => mac.run(["make_user"])],
  ["step 2", release],
  ["step 3", secrets],
  ["the records", records],
  ["a draft of a plist", (mac) => writeFileSync(`${mac.paths.SERVICE_PLIST}.new`, "a draft\n")],
  ["step 4", (mac) => mac.run(["write_service"])],
  ["step 5", login],
  ["step 6", todos],
  [
    "step 7",
    (mac) => {
      mac.run(["service_enable", "service_start"]);
      mac.write(
        "ps",
        "root 0 1 /sbin/launchd\nbumbo 1 4242 node bumbo run\nbumbo 4242 4243 opencode\n",
      );
    },
  ],
  [
    "an update that runs",
    (mac) => {
      mac.write(`loaded/${SUPERVISOR}`, "\n");
      mac.write("ps", `${mac.read("ps")}bumbo 1 4300 node supervise\n`);
    },
  ],
];

const LINUX_STEPS: Step<ReturnType<typeof standInLinux>>[] = [
  [
    "the user",
    (linux) => {
      const home = linux.host.paths.BUMBO_HOME as string;
      linux.write("passwd", `bumbo:x:999:999::${home}:/bin/bash\n`);
      linux.write("group", "bumbo:x:999:\n");
      mkdirSync(home);
      linux.own(home, "bumbo");
    },
  ],
  [
    "step 1",
    (linux) => {
      linux.write("linger", "yes\n");
      linux.write("ps", `${linux.read("ps")}bumbo 900 systemd\nbumbo 901 (sd-pam)\n`);
    },
  ],
  ["step 2", release],
  ["step 3", secrets],
  ["step 4", records],
  ["step 5", login],
  ["step 6", todos],
  [
    "step 7",
    (linux) => {
      linux.write("units/bumbo.service", "");
      linux.write("ps", `${linux.read("ps")}bumbo 4242 node\nbumbo 4243 opencode\n`);
    },
  ],
  [
    "an update that runs",
    (linux) => {
      linux.write("units/bumbo-update-v0.3.0.service", "");
      linux.write("ps", `${linux.read("ps")}bumbo 4300 node\n`);
    },
  ],
];

const install = <T extends Made>(make: () => T, steps: Step<T>[], upTo?: string): T => {
  const made = make();
  for (const [what, does] of steps) {
    does(made);
    if (what === upTo) break;
  }
  return made;
};

const JOBS_ON_MAC = "The launchd jobs of Bumbo and of its updates";
const PROCESSES = "The processes of the user bumbo";

const SYSTEMS = [
  {
    system: "a Mac",
    file: "darwin.sh",
    empty: madeMac as () => Made,
    steps: MAC_STEPS.map(([what]) => what),
    installed: (upTo?: string): Made => install(madeMac, MAC_STEPS, upTo),
    parts: ({ host: { paths } }: Made) => [
      JOBS_ON_MAC,
      paths.SERVICE_PLIST,
      paths.SUPERVISOR_PLIST,
      dirname(paths.SUPERVISOR_PLIST as string),
      paths.SUDO_RULE,
      paths.LOGS,
      PROCESSES,
      paths.BUMBO_HOME,
      "The user bumbo",
      "The group bumbo",
    ],
    order: ({ host: { paths } }: Made) => {
      const moved = (path = "") => path.replace(`${paths.BUMBO_HOME}`.replace(/Users.*/, ""), "");
      return [
        ...[SERVICE, SUPERVISOR].map((label) => `launchctl bootout system/${label}`),
        "kill -s TERM 4242 4243 4300",
        "tar -czf - -C Users/bumbo home",
        `rm -rf ${moved(paths.SERVICE_PLIST)}`,
        `rm -rf ${moved(paths.SUPERVISOR_PLIST)}`,
        `rm -rf ${moved(dirname(paths.SUPERVISOR_PLIST as string))}`,
        ...["etc/sudoers.d/bumbo", moved(paths.LOGS), "Users/bumbo"].map(
          (path) => `rm -rf ${path}`,
        ),
        "dscl . -delete /Users/bumbo",
        "dscl . -delete /Groups/bumbo",
      ];
    },
    left: ["  the Command Line Tools, which other programs of this Mac may use"],
    service: SERVICE,
    supervisor: SUPERVISOR,
    /** What the stand-ins are asked that changes the host, in the spec's order. */
    changes: /^(launchctl bootout|rm|kill|dscl \. -(create|delete)|tar -c)/,
    userRefuses: "dscl_refuses",
    userWords: "allow Terminal under System Settings, Privacy & Security, Full Disk Access",
  },
  {
    system: "Linux",
    file: "linux.sh",
    empty: standInLinux as () => Made,
    steps: LINUX_STEPS.map(([what]) => what),
    installed: (upTo?: string): Made => install(standInLinux, LINUX_STEPS, upTo),
    parts: ({ host: { paths } }: Made) => [
      "Bumbo's service, and the supervisor of an update",
      "Linger for the user bumbo",
      PROCESSES,
      paths.BUMBO_HOME,
      "The user bumbo with its group",
    ],
    order: () => [
      ...["bumbo.service", "bumbo-update-*.service", "bumbo.service"].map(
        (unit) => `systemctl --user -M bumbo@ stop ${unit}`,
      ),
      "kill -s TERM 4242 4243 4300",
      "tar -czf - -C home/bumbo home",
      "loginctl disable-linger bumbo",
      "kill -s TERM 900 901",
      "rm -rf home/bumbo",
      "userdel bumbo",
    ],
    left: [],
    service: "bumbo.service",
    supervisor: "bumbo-update-",
    changes:
      /^(systemctl .* stop|loginctl disable-linger|rm|kill|userdel|groupdel|tar -c|the manager was started)/,
    userRefuses: "user_stays",
    userWords: "The user bumbo could not be deleted",
  },
];

/** Every file of the host with what is in it, but for what the stand-ins keep for themselves. */
const files = ({ host }: Made): Record<string, string> => {
  const found: Record<string, string> = {};
  const look = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (dir === host.dir && /^(asked|owners|tried|.*bin)$/.test(entry.name)) continue;
      if (entry.isDirectory()) {
        found[path] = "a directory";
        look(path);
      } else {
        found[path] = entry.isSymbolicLink() ? readlinkSync(path) : readFileSync(path, "utf8");
      }
    }
  };
  look(host.dir);
  return found;
};

const asked = (made: Made) => {
  const lines = made.read("asked").split("\n").slice(0, -1);
  made.write("asked", "");
  return lines;
};

/** The lines of what it says that have a number, which are those of its parts. */
const numbered = (said: string) => said.split("\n").filter((line) => /^\d+\. /.test(line));

describe.each(SYSTEMS)("deploy/uninstall.sh on $system", (system) => {
  const { empty, installed, parts, changes } = system;
  const RECORDS = (made: Made) => join(made.host.paths.BUMBO_HOME as string, "home");
  const lines = (made: Made, words: string) =>
    parts(made).map((what, n) => `${n + 1}. ${what}: ${words}`);
  const changed = (made: Made) => asked(made).filter((line) => changes.test(line));

  describe("with records there", () => {
    it("and no word on them says so, prints its usage, changes nothing and exits 2", () => {
      const made = installed();
      asked(made);
      const before = files(made);

      const { stdout, stderr, status } = uninstall(made.host, ["--yes"]);

      expect(stdout).toBe("");
      expect(stderr).toBe(
        `The records are in ${RECORDS(made)}: say whether to save them or to delete them.\n${USAGE}`,
      );
      expect(status).toBe(2);
      expect(changed(made)).toEqual([]);
      expect(files(made)).toEqual(before);
    });

    it.each([
      [["--save-home"]],
      [["--save-home", ""]],
      [["--save-home", "a.tar.gz", "--delete-home"]],
      [["--delete"]],
      [["home"]],
    ])("and %j prints its usage and exits 2", (args) => {
      const made = installed();
      const before = files(made);
      expect(uninstall(made.host, args)).toMatchObject({ stdout: "", stderr: USAGE, status: 2 });
      expect(files(made)).toEqual(before);
    });
  });

  it.each(system.steps)(
    "takes out an install that stopped after %s, and then finds nothing",
    (step) => {
      const before = files(empty());
      const made = installed(step);
      const fresh = Object.keys(before).length;

      const first = uninstall(made.host, ["--delete-home", "--yes"]);
      expect(first.stderr).toBe("");
      expect(first.status).toBe(0);
      expect(first.stdout.trimEnd().split("\n").at(-1)).toBe(LAST);
      expect(
        numbered(first.stdout).map((line) => line.replace(/: (removed|already gone)$/, "")),
      ).toEqual(parts(made).map((what, n) => `${n + 1}. ${what}`));
      expect(first.stdout).toContain(": removed\n");
      const after = files(made);
      expect(Object.keys(after)).toHaveLength(fresh);
      expect(Object.values(after).join("\n")).not.toContain("bumbo");

      asked(made);
      const second = uninstall(made.host, ["--delete-home", "--yes"]);
      expect(second).toMatchObject({ stderr: "", status: 0 });
      expect(numbered(second.stdout)).toEqual(lines(made, "already gone"));
      expect(changed(made)).toEqual([]);
      expect(files(made)).toEqual(after);
    },
  );

  it("says one line for each part, then what it leaves, then that Bumbo is off", () => {
    const made = installed();
    const { stdout, stderr, status, checkout } = uninstall(made.host, ["--delete-home", "--yes"]);

    expect(stdout.split("\n")).toEqual([
      ...lines(made, "removed"),
      "Not taken out, and yours to delete by hand:",
      `  this clone, ${checkout}`,
      "  the bot in the Discord developer portal, and its token with it",
      ...system.left,
      LAST,
      "",
    ]);
    expect([stderr, status]).toEqual(["", 0]);
  });

  describe("without --yes", () => {
    it("lists what it will delete, and goes on on the word `remove`", () => {
      const made = installed();
      const { stdout, status } = uninstall(made.host, ["--delete-home"], { input: "remove\n" });
      const question = stdout.slice(0, stdout.indexOf("1. "));

      const paths = Object.values(made.host.paths).filter((path) => !path.endsWith("/sudoers"));
      for (const path of paths) {
        const listed = path.endsWith(`${SUPERVISOR}.plist`) ? dirname(path) : path;
        expect(question).toContain(`\n  ${listed}\n`);
      }
      expect(question).toContain("\n  the user bumbo and its group\n");
      expect(question).toContain(`The records in ${RECORDS(made)} are deleted too`);
      expect(question).toMatch(/Type remove and press Enter to go on: $/);
      expect(status).toBe(0);
      expect(stdout).toContain(LAST);
    });

    it.each(["", "\n", "yes\n", "Remove\n", "remove it\n"])("changes nothing on %j", (input) => {
      const made = installed();
      asked(made);
      const before = files(made);
      const { stderr, status } = uninstall(made.host, ["--delete-home"], { input });
      expect([stderr, status]).toEqual(["Nothing was changed.\n", 1]);
      expect(changed(made)).toEqual([]);
      expect(files(made)).toEqual(before);
    });
  });

  describe("--save-home", () => {
    const save = (made: Made, file: string, more = {}) =>
      uninstall(made.host, ["--save-home", file, "--yes"], more);

    it("saves the records for the one who ran sudo, once nothing of Bumbo's runs", () => {
      const made = installed();
      asked(made);
      const file = join(emptyDir(), "bumbo home.tar.gz");
      const { stdout, stderr, status } = save(made, file);

      expect(stderr).toBe("");
      expect(status).toBe(0);
      expect(stdout).toContain(`\nThe records are saved in ${file}.\n2. `);
      expect(mode(file)).toBe("600");
      expect(made.read(`owners/${file.replaceAll("/", "_")}`)).toBe("501:20\n");
      const list = spawnSync("tar", ["-tzf", file], { encoding: "utf8" }).stdout.split("\n");
      expect(list[0]).toBe("home/");
      expect(list).toEqual(expect.arrayContaining(["home/.git/HEAD", "home/settings/bumbo.json"]));

      const did = asked(made);
      const archived = did.findIndex((line) => line.startsWith("tar -c"));
      const manager = system.file === "linux.sh" ? 2 : 0;
      expect(did[archived + 1]).toBe(`COPYFILE_DISABLE=1 with ${manager} processes`);
      expect(
        did.slice(0, archived).filter((line) => /^(rm|dscl .* -delete|userdel)/.test(line)),
      ).toEqual([]);
      expect(did).not.toContain("the manager was started");
      expect(existsSync(RECORDS(made))).toBe(false);
    });

    it.each([".git/HEAD", "settings/bumbo.json"])(
      "says that the records were not whole when they had no %s, and saves what is there",
      (lost) => {
        const made = installed();
        rmSync(join(RECORDS(made), lost));
        const file = join(emptyDir(), "saved.tar.gz");
        const { stdout, status } = save(made, file);
        expect(stdout).toContain(
          `\nThe records are saved in ${file}.\nThey were not whole before that: ${RECORDS(made)}/${lost} was not there. The file has all that was.\n`,
        );
        expect(status).toBe(0);
        const { stdout: list } = spawnSync("tar", ["-tzf", file], { encoding: "utf8" });
        expect(list).toContain("home/soul.md\n");
      },
    );

    it("deletes nothing when the file cannot be made", () => {
      const made = installed();
      const directory = emptyDir();
      const file = join(directory, "saved.tar.gz");
      // The file is there by the time that it is made.
      const { stderr, status } = save(made, file, { vars: { on_kill: `: >'${file}'` } });
      expect(stderr).toContain(`${file} could not be made`);
      expect(stderr.endsWith(AGAIN)).toBe(true);
      expect([status, readFileSync(file, "utf8")]).toEqual([1, ""]);
      expect(existsSync(RECORDS(made))).toBe(true);
    });

    it("takes a file by its name alone, in the directory it is run from", () => {
      const made = installed();
      const cwd = emptyDir();
      expect(save(made, "saved.tar.gz", { cwd }).status).toBe(0);
      expect(existsSync(join(cwd, "saved.tar.gz"))).toBe(true);
    });

    it("goes on without a file when there are no records", () => {
      const made = installed("step 1");
      const file = join(emptyDir(), "saved.tar.gz");
      const { stdout, status } = save(made, file);
      expect(stdout).toContain(`There are no records to save: ${RECORDS(made)} is not there.\n`);
      expect([status, existsSync(file)]).toEqual([0, false]);
    });

    /** Each names the file to save to, given the host. */
    const refused: [string, (made: Made) => string, string][] = [
      [
        "a file that is there",
        () => {
          const file = join(emptyDir(), "saved.tar.gz");
          writeFileSync(file, "another\n");
          return file;
        },
        "is there already",
      ],
      [
        "a link that names nothing",
        () => {
          const file = join(emptyDir(), "saved.tar.gz");
          symlinkSync("nothing", file);
          return file;
        },
        "is there already",
      ],
      ["a directory that is not there", () => join(emptyDir(), "no/saved.tar.gz"), "is not there"],
      ["no name", () => `${emptyDir()}/`, "names no file"],
      [
        "a file in the user's home",
        ({ host }) => `${host.paths.BUMBO_HOME}/saved.tar.gz`,
        "would be deleted",
      ],
      [
        "a file in the records",
        (made) => `${RECORDS(made)}/settings/saved.tar.gz`,
        "would be deleted",
      ],
      [
        "a file in the user's home by way of a link",
        ({ host }) => {
          const link = join(emptyDir(), "elsewhere");
          symlinkSync(join(host.paths.BUMBO_HOME as string, "app"), link);
          return join(link, "saved.tar.gz");
        },
        "would be deleted",
      ],
      [
        "a file in the user's home by way of `..`",
        ({ host }) => `${host.paths.BUMBO_HOME}/app/../saved.tar.gz`,
        "would be deleted",
      ],
      [
        "a name that a disk without capitals takes for the user's home",
        ({ host }) => join(dirname(host.paths.BUMBO_HOME as string), "BUMBO"),
        "would be deleted",
      ],
    ];
    it.each(refused)("refuses %s, and changes nothing", (_, named, words) => {
      const made = installed();
      const file = named(made);
      asked(made);
      const before = files(made);
      const { stdout, stderr, status } = save(made, file);
      expect(stdout).toBe("");
      expect(stderr).toContain(words);
      expect(stderr).toMatch(/Nothing was changed\.\n$/);
      expect(status).toBe(1);
      expect(changed(made)).toEqual([]);
      expect(files(made)).toEqual(before);
    });

    it("refuses any file while an update runs, and --delete-home goes on", () => {
      const made = installed();
      const record = join(made.host.paths.BUMBO_HOME as string, "app/state/update.json");
      writeFileSync(record, '{\n  "tag": "v0.3.0",\n  "state": "running"\n}\n');
      asked(made);
      const before = files(made);
      const file = join(emptyDir(), "saved.tar.gz");

      const { stderr, status } = save(made, file);
      expect(stderr).toContain("bumbo update <tag>");
      expect(stderr).toMatch(/Nothing was changed\.\n$/);
      expect([status, existsSync(file)]).toEqual([1, false]);
      expect(changed(made)).toEqual([]);
      expect(files(made)).toEqual(before);

      expect(uninstall(made.host, ["--delete-home", "--yes"])).toMatchObject({
        stderr: "",
        status: 0,
      });
    });

    it("saves nothing when an update began while Bumbo was being stopped", () => {
      const made = installed();
      const record = join(made.host.paths.BUMBO_HOME as string, "app/state/update.json");
      const file = join(emptyDir(), "saved.tar.gz");
      const { stderr, status } = save(made, file, {
        vars: { on_kill: `echo '{"state":"running"}' >'${record}'` },
      });
      expect(stderr).toContain("Nothing was saved or deleted: run this again after it.");
      expect([status, existsSync(file), existsSync(RECORDS(made))]).toEqual([1, false, true]);
    });

    it.each([
      ["the disk is full", { disk_full: "1" }, "is not whole"],
      ["the archive cannot be read back", { tar_reads_nothing: "1" }, "could not be read back"],
      [
        "the archive lacks a file",
        { tar_leaves_out: "bumbo.json" },
        "does not have home/settings/bumbo.json",
      ],
      ["the file cannot be given away", { chown_refuses: "1" }, "could not be given to you"],
      ["a process of the user stays", { immortal: "1" }, "still has processes"],
    ] as [string, Record<string, string>, string][])(
      "deletes nothing when %s",
      (_, vars, words) => {
        const made = installed();
        const before = files(made);
        const { stdout, stderr, status } = save(made, join(emptyDir(), "saved.tar.gz"), { vars });

        expect(stderr).toContain(words);
        expect(stderr.endsWith(AGAIN)).toBe(true);
        expect(status).toBe(1);
        expect(numbered(stdout)).toHaveLength(1);
        const after = files(made);
        const jobs = /\/(units|loaded)\/|\/ps$/;
        expect(
          Object.keys(before).filter((path) => !jobs.test(path) && after[path] !== before[path]),
        ).toEqual([]);
      },
    );
  });

  it("goes in the spec's order", () => {
    const made = installed();
    asked(made);
    const file = join(emptyDir(), "saved.tar.gz");
    expect(uninstall(made.host, ["--save-home", file, "--yes"]).status).toBe(0);
    // The archive goes to a file that is open already. Linux refuses to let root open one again to
    // write that was given to another in a directory like `/tmp`.
    const did = changed(made).map((line) => line.replaceAll(`${made.host.dir}/`, ""));
    expect(did).toEqual(system.order(made));
  });

  it("deletes nothing it cannot know to be without processes, and names what to do", () => {
    const made = installed();
    const vars = { ps_broken: "1" };
    const file = join(emptyDir(), "saved.tar.gz");
    const { stderr, status } = uninstall(made.host, ["--save-home", file, "--yes"], { vars });
    expect(stderr).toBe(`The processes of this host were not listed: run this again.\n${AGAIN}`);
    expect([status, existsSync(file), existsSync(RECORDS(made))]).toEqual([1, false, true]);
  });

  describe("the two jobs", () => {
    it("are both stopped when the supervisor starts Bumbo in its last moments", () => {
      const made = installed();
      const vars = { starts_the_other: "1" };
      const { stderr, status } = uninstall(made.host, ["--delete-home", "--yes"], { vars });
      expect([stderr, status]).toEqual(["", 0]);
    });

    it.each([system.service, system.supervisor])(
      "keep everything where it is while %s stays",
      (stays) => {
        const made = installed();
        asked(made);
        const before = files(made);
        const { stdout, stderr, status } = uninstall(made.host, ["--delete-home", "--yes"], {
          vars: { stays },
        });
        expect(stdout).toBe("");
        expect(stderr).toMatch(/^1\. .*: not removed: .*run this again/);
        expect(stderr).toMatch(/\nNothing was saved or deleted\.\n$/);
        expect(status).toBe(1);
        const after = files(made);
        const jobs = /\/(units|loaded)\//;
        expect(
          Object.keys(before).filter((path) => !jobs.test(path) && after[path] !== before[path]),
        ).toEqual([]);
      },
    );
  });

  it("ends by force a process that does not end when asked to", () => {
    const made = installed();
    asked(made);
    const vars = { clings: "1" };
    expect(uninstall(made.host, ["--delete-home", "--yes"], { vars }).status).toBe(0);
    const kills = asked(made).filter((line) => line.startsWith("kill"));
    expect(kills[0]).toMatch(/^kill -s TERM .*4242/);
    expect(kills.at(-1)).toMatch(/^kill -s KILL .*4242/);
  });

  it("names a part that fails with what to do, tries the rest and exits 1", () => {
    const made = installed();
    const vars = { immortal: "1" };
    const { stdout, stderr, status } = uninstall(made.host, ["--delete-home", "--yes"], { vars });
    const n = parts(made).indexOf(PROCESSES) + 1;
    expect(stderr).toMatch(
      new RegExp(
        `^${n}\\. ${PROCESSES}: not removed: .*restart this host, and run this again.*\\n`,
      ),
    );
    expect(stderr).toContain("Bumbo is not wholly off this host: do what the lines above say.\n");
    // The user stays with its processes, since without it the next run would not know them.
    const home = parts(made).indexOf(made.host.paths.BUMBO_HOME as string);
    expect(numbered(stdout)).toEqual(
      lines(made, "removed")
        .slice(0, home + 1)
        .toSpliced(n - 1, 1),
    );
    for (const kept of parts(made).slice(home + 1)) {
      expect(stderr).toContain(`. ${kept}: not removed: `);
    }
    expect(stdout).not.toContain(LAST);
    expect(status).toBe(1);

    const again = uninstall(made.host, ["--yes"], { vars });
    expect(again.stderr).toContain(`${n}. ${PROCESSES}: not removed: `);
    expect([again.status, again.stdout.includes(LAST)]).toEqual([1, false]);
    expect(uninstall(made.host, ["--yes"])).toMatchObject({ stderr: "", status: 0 });
  });

  it("keeps the user and the group while the home is there in part, and then takes out all three", () => {
    const made = installed();
    const vars = { rm_refuses: "/bumbo" };
    const home = made.host.paths.BUMBO_HOME as string;
    const { stdout, stderr, status } = uninstall(made.host, ["--delete-home", "--yes"], { vars });
    expect(stderr).toContain(`${home}: not removed: ${home} could not be deleted`);
    expect(stderr).toContain(`The user bumbo and its group: kept, since ${home} is still there\n`);
    expect(status).toBe(1);
    expect(stdout).not.toContain(LAST);
    expect(existsSync(home)).toBe(true);

    const next = uninstall(made.host, ["--delete-home", "--yes"]);
    expect(next).toMatchObject({ stderr: "", status: 0 });
    const last = numbered(next.stdout).slice(parts(made).indexOf(home));
    expect(last).toEqual(lines(made, "removed").slice(parts(made).indexOf(home)));
  });

  it("says what to do when the system keeps the user, and the next run takes it out", () => {
    const made = installed();
    const vars = { [system.userRefuses]: "1" };
    const { stderr, status } = uninstall(made.host, ["--delete-home", "--yes"], { vars });
    expect(stderr).toContain(system.userWords);
    expect(status).toBe(1);
    expect(uninstall(made.host, ["--yes"])).toMatchObject({ stderr: "", status: 0 });
  });

  it("leaves the home alone when it is a link, and keeps the user", () => {
    const made = installed("the user");
    const home = made.host.paths.BUMBO_HOME as string;
    const elsewhere = emptyDir();
    writeFileSync(join(elsewhere, "another's"), "");
    if (existsSync(home)) spawnSync("rmdir", [home]);
    symlinkSync(elsewhere, home);
    made.own(home, "bumbo");
    const { stderr, status } = uninstall(made.host, ["--delete-home", "--yes"]);
    expect(stderr).toContain(`${home} is a link, so it is left alone`);
    expect(stderr).toContain("kept, since");
    expect(status).toBe(1);
    expect([readlinkSync(home), readdirSync(elsewhere)]).toEqual([elsewhere, ["another's"]]);
  });

  it.each(["daniel", "root"])(
    "leaves the home alone when it is %s's, and keeps the user",
    (owner) => {
      const made = installed();
      const home = made.host.paths.BUMBO_HOME as string;
      made.own(home, owner);
      const { stderr, status } = uninstall(made.host, ["--delete-home", "--yes"]);
      expect(stderr).toContain(`${home} belongs to ${owner} and not to bumbo, so it is left alone`);
      expect(status).toBe(1);
      expect(existsSync(join(home, "home/soul.md"))).toBe(true);
    },
  );

  it("changes nothing when the user bumbo is another's", () => {
    const made = installed();
    if (system.file === "linux.sh") made.write("passwd", "bumbo:x:999:999::/srv/bumbo:/bin/bash\n");
    else made.write("ds/Users/bumbo", "UniqueID: 502\nNFSHomeDirectory: /srv/bumbo\n");
    asked(made);
    const before = files(made);
    const { stderr, status } = uninstall(made.host, ["--delete-home", "--yes"]);
    expect(stderr).toMatch(/^The user bumbo is there, but its home is .* Nothing was changed\.\n$/);
    expect(status).toBe(1);
    expect(changed(made)).toEqual([]);
    expect(files(made)).toEqual(before);
  });
});

describe("deploy/uninstall.sh on a Mac", () => {
  it("says to allow Terminal when macOS keeps the user and the group", () => {
    const mac = install(madeMac, MAC_STEPS);
    const vars = { dscl_refuses: "1" };
    const { stderr } = uninstall(mac.host, ["--delete-home", "--yes"], { vars });
    for (const record of ["/Users/bumbo", "/Groups/bumbo"]) {
      expect(stderr).toContain(`delete ${record}: allow Terminal under System Settings`);
    }
  });

  it("tries the rest when a directory cannot be deleted", () => {
    const mac = install(madeMac, MAC_STEPS);
    const directory = dirname(mac.paths.SUPERVISOR_PLIST);
    const vars = { rm_refuses: "/Library/Bumbo" };
    const { stdout, stderr, status } = uninstall(mac.host, ["--delete-home", "--yes"], { vars });
    expect(stderr).toMatch(/^4\. .*See what keeps it, and run this again\. It said: rm: /);
    expect([status, existsSync(directory), numbered(stdout).length]).toEqual([1, true, 9]);
    expect(uninstall(mac.host, []).stdout).not.toContain(LAST);
    expect(uninstall(mac.host, ["--yes"])).toMatchObject({ stderr: "", status: 0 });
    expect(existsSync(directory)).toBe(false);
  });
});

describe("deploy/uninstall.sh on Linux", () => {
  const remove = (linux: ReturnType<typeof standInLinux>, vars = {}, args = ["--delete-home"]) =>
    uninstall(linux.host, [...args, "--yes"], { vars });

  it("does not start the manager of the user's units, which would start Bumbo", () => {
    const linux = install(standInLinux, LINUX_STEPS, "step 4");
    linux.write("ps", "root 1 systemd\n");
    expect(remove(linux)).toMatchObject({ stderr: "", status: 0 });
    expect(asked(linux)).not.toContain("the manager was started");
  });

  it("leaves that manager and linger as they were when the records are not saved", () => {
    const linux = install(standInLinux, LINUX_STEPS);
    const file = join(emptyDir(), "saved.tar.gz");
    expect(remove(linux, { disk_full: "1" }, ["--save-home", file]).status).toBe(1);
    expect(linux.read("ps")).toContain("bumbo 900 systemd\nbumbo 901 (sd-pam)\n");
    expect(linux.read("ps")).not.toContain("bumbo 4242");
    expect(linux.read("linger")).toBe("yes\n");
  });

  it("deletes nothing when that manager does not say whether Bumbo runs", () => {
    const linux = install(standInLinux, LINUX_STEPS);
    const { stderr, status } = remove(linux, { systemd_says_nothing: "1" });
    expect(stderr).toMatch(/did not say whether Bumbo runs.*\nNothing was saved or deleted\.\n$/);
    expect([status, linux.has("home/bumbo/home")]).toEqual([1, true]);
  });

  it("deletes the group too where userdel keeps it", () => {
    const linux = install(standInLinux, LINUX_STEPS);
    expect(remove(linux, { keeps_group: "1" }).status).toBe(0);
    expect([linux.read("passwd"), linux.read("group")]).toEqual(["", ""]);
  });

  it("does not say that linger is gone when nothing said so", () => {
    const linux = install(standInLinux, LINUX_STEPS);
    const { stderr, status } = remove(linux, { logind_is_down: "1" });
    expect(stderr).toMatch(/^2\. Linger for the user bumbo: not removed: .*run this again\.\n/);
    expect(status).toBe(1);
  });

  it("names linger when it stays, and tries the rest", () => {
    const linux = install(standInLinux, LINUX_STEPS);
    const { stderr, status } = remove(linux, { linger_stays: "1" });
    expect(stderr).toMatch(/^2\. Linger for the user bumbo: not removed: .*run this again\.\n/);
    expect([status, linux.has("home/bumbo"), linux.read("passwd")]).toEqual([1, false, ""]);
  });
});

describe("the paths of deploy/uninstall.sh", () => {
  const functions = (path: string) =>
    new Map(
      [...tracked(path).matchAll(/^(\w+)\(\) \{$[\s\S]*?^\}$/gm)].map(([body, name]) => [
        name,
        body,
      ]),
    );
  const script = tracked("deploy/uninstall.sh");

  it("are constants, and the ones the install has", () => {
    // Only the shell itself, and where `uname` and `dirname` are on every system.
    expect(script.match(/(?<![\w.}*%"-])\/(Users|home|Library|etc|var|opt|usr)\b[\w/.]*/g)).toEqual(
      ["/usr/bin", "/usr/bin"],
    );
    expect(script.match(/^\w+="\$BUMBO_HOME.*$/gm)).toEqual([
      'APP="$BUMBO_HOME/app"',
      'HOME_THERE="$BUMBO_HOME/home"',
    ]);
    expect(tracked("deploy/install.sh")).toContain('\nAPP="$BUMBO_HOME/app"\n');
  });

  it.each([
    ["linux.sh", ["/home/bumbo"]],
    [
      "darwin.sh",
      [
        `/Library/LaunchDaemons/${SERVICE}.plist`,
        `/Library/LaunchDaemons/${SERVICE}.plist.new`,
        "/Library/Bumbo",
        "/etc/sudoers.d/bumbo",
        "/etc/sudoers.d/bumbo.new",
        "/Library/Logs/Bumbo",
        "/Users/bumbo",
      ],
    ],
  ])(
    "are these in deploy/host/%s, by the names its half of the install has for them",
    (file, paths) => {
      const { stdout } = spawnSync(
        "bash",
        ["--norc", "-euc", 'source "$1"; removed_paths', "-", `deploy/host/${file}`],
        {
          cwd: CHECKOUT,
          encoding: "utf8",
        },
      );
      expect(stdout.trimEnd().split("\n")).toEqual(paths);

      const all = functions(`deploy/host/${file}`);
      const removal = ["removed_paths", "stop_jobs", "remove_own_parts", "remove_user"].map(
        (name) => all.get(name) as string,
      );
      const named = removal.join("\n").match(/\$\{?[A-Z][A-Z_]+/g) ?? [];
      const install = [...all].filter(([name]) => !/^(remove|stop_jobs)/.test(name as string));
      const others = tracked("deploy/install.sh") + install.map(([, body]) => body).join("\n");
      for (const name of new Set(named)) {
        if (name !== "$JOBS_WORDS") expect(others).toContain(name.replace("{", ""));
      }
    },
  );

  it("belong to functions that both scripts have alike", () => {
    const [install, removal] = [functions("deploy/install.sh"), functions("deploy/uninstall.sh")];
    for (const name of ["fail", "host_file", "need_host", "updating"]) {
      expect(removal.get(name)).toBeTruthy();
      expect(removal.get(name)).toBe(install.get(name));
    }
  });
});
