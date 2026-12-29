import { existsSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { git as homeGit } from "../../src/home/git.ts";
import { createHome, openHome } from "../../src/home/home.ts";
import type { Settings } from "../../src/home/settings.ts";
import {
  BUMBO,
  commits,
  emptyDir,
  freshHome,
  git,
  openedHome,
  read,
  write,
} from "../support/home.ts";

function directories(dir: string, under = ""): string[] {
  return readdirSync(join(dir, under), { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && entry.name !== ".git")
    .flatMap((entry) => {
      const path = `${under}${entry.name}/`;
      return [path, ...directories(dir, path)];
    });
}

describe("a fresh home", () => {
  it("is a git repository with one commit by Bumbo and nothing left over", () => {
    const home = freshHome();

    expect(commits(home)).toEqual([`${BUMBO}: home: create`]);
    expect(git(home, "status", "--porcelain")).toBe("");
    expect(git(home, "ls-files").trimEnd().split("\n")).toEqual([
      ".gitignore",
      "INDEX.md",
      "SOUL.md",
      "settings/bumbo.json",
    ]);
    expect(read(home, "SOUL.md")).toBe("You are Bumbo, a made-up voice.\n");
  });

  // Git's own default leaves loose objects to be lost in a power cut.
  it("is written by a git that syncs its objects", () => {
    expect(homeGit(freshHome(), "config", "--get", "core.fsync")).toBe("committed\n");
  });

  // A new directory needs its line in the list in src/home/index.ts.
  it("holds no directory that INDEX.md does not name", () => {
    const home = freshHome();
    const index = read(home, "INDEX.md");

    expect(directories(home).sort()).toEqual([
      "playbooks/",
      "settings/",
      "store/",
      "todo/",
      "triggers/",
    ]);
    for (const directory of directories(home)) expect(index).toContain(`- \`${directory}\``);
    expect(index).toContain("- `SOUL.md`");
  });

  it("keeps the database out of git", () => {
    const home = freshHome();
    write(home, "store/bumbo.db", "not a real database");

    expect(git(home, "status", "--porcelain")).toBe("");
  });

  it("writes the settings with the defaults", () => {
    expect(JSON.parse(read(freshHome(), "settings/bumbo.json"))).toEqual({
      zone: "Asia/Taipei",
      briefTime: "08:00",
      quietHours: ["22:00", "08:00"],
      pingsPerDay: 3,
      channels: {},
      harness: "opencode",
      model: { opencode: "claude-agent/sonnet", "claude-code": "sonnet" },
      maxModelSessions: 1,
      turnTimeoutSeconds: 180,
      releaseRepo: "Chan-Software-Services/bumbo",
    });
  });

  it("writes the settings it is given over the defaults", () => {
    const home = freshHome({ zone: "America/Vancouver", danielUserId: "100000000000000001" });

    expect(openedHome(home).settings).toMatchObject({
      zone: "America/Vancouver",
      danielUserId: "100000000000000001",
      briefTime: "08:00",
    });
  });

  it("leaves what a home already holds when it is created again", () => {
    const home = freshHome({ zone: "America/Vancouver" });
    write(home, "SOUL.md", "Daniel's own words.\n");

    createHome(home, { soul: "Another template.\n" });

    expect(read(home, "SOUL.md")).toBe("Daniel's own words.\n");
    // Daniel's uncommitted words are not passed off as Bumbo's own write.
    expect(commits(home)).toEqual([`${BUMBO}: home: create`]);
    expect(git(home, "status", "--porcelain")).toBe(" M SOUL.md\n");
    expect(openedHome(home).settings.zone).toBe("America/Vancouver");
  });
});

describe("opening a home", () => {
  it("refuses a directory that is not a home", () => {
    expect(() => openedHome(emptyDir())).toThrow("is not a Bumbo home");
  });

  it("commits nothing when nothing changed", () => {
    const home = freshHome();

    openedHome(home);

    expect(commits(home)).toEqual([`${BUMBO}: home: create`]);
  });

  it("writes INDEX.md again from the fixed list", () => {
    const home = freshHome();
    const index = read(home, "INDEX.md");
    write(home, "INDEX.md", "An old index.\n");
    git(home, "add", "INDEX.md");
    git(home, "commit", "-qm", "old");

    openedHome(home);

    expect(read(home, "INDEX.md")).toBe(index);
    expect(commits(home)[0]).toBe(`${BUMBO}: home: index`);
  });

  it("makes the empty directories again after a clone lost them", () => {
    const home = freshHome();
    rmSync(join(home, "playbooks"), { recursive: true });

    openedHome(home);

    expect(directories(home)).toContain("playbooks/");
  });

  it("commits a change it finds uncommitted", () => {
    const home = freshHome();
    write(home, "SOUL.md", "Edited while Bumbo was stopped.\n");
    write(home, "notes.md", "A new file.\n");

    openedHome(home);

    expect(commits(home)[0]).toBe(`${BUMBO}: recover: uncommitted change found at start`);
    expect(git(home, "status", "--porcelain")).toBe("");
    expect(git(home, "show", "HEAD:SOUL.md")).toBe("Edited while Bumbo was stopped.\n");
  });

  it.each([
    ["zone", { zone: "Asia/Nowhere" }],
    ["briefTime", { briefTime: "8am" }],
    ["quietHours.1", { quietHours: ["22:00", "24:00"] }],
    ["pingsPerDay", { pingsPerDay: -1 }],
    ["harness", { harness: "other" }],
    ["pingPerDay", { pingPerDay: 3 }],
    ["danielUserId", { danielUserId: "" }],
    ["guildId", { guildId: "made up" }],
    ["channels.chat", { channels: { chat: "chat\n" } }],
  ])("names the key %s of an invalid settings file and changes nothing", (key, settings) => {
    const home = freshHome();
    write(home, "settings/bumbo.json", JSON.stringify(settings));
    write(home, "INDEX.md", "An old index.\n");

    expect(() => openedHome(home)).toThrow(new RegExp(`^settings/bumbo\\.json: .*${key}`));
    expect(read(home, "INDEX.md")).toBe("An old index.\n");
    expect(commits(home)).toHaveLength(1);
  });

  it("changes nothing when the door refuses an id among the settings", () => {
    const home = freshHome({ guildId: "bumbo" });
    write(home, "SOUL.md", "Edited while Bumbo was stopped.\n");
    write(home, ".git/index.lock", "");
    const checkIds = ({ guildId }: Settings) => {
      throw new Error(`guildId: ${guildId} is refused`);
    };

    expect(() => openHome(home, checkIds)).toThrow("guildId: bumbo is refused");

    expect(existsSync(join(home, ".git/index.lock"))).toBe(true);
    expect(commits(home)).toEqual([`${BUMBO}: home: create`]);
  });

  it("names a settings file that is not JSON", () => {
    const home = freshHome();
    write(home, "settings/bumbo.json", "{ zone:");

    expect(() => openedHome(home)).toThrow(/^settings\/bumbo\.json: /);
  });

  it("takes any id without a space, whichever door it is of", () => {
    const ids = {
      danielUserId: "@daniel:made-up.example",
      guildId: "T0MADEUP",
      channels: { brief: "C1", needsYou: "+15550100", chat: "-100200", activity: "#activity" },
    };

    expect(openedHome(freshHome(ids)).settings).toMatchObject(ids);
  });
});

/** The settings file as v0.1.0 writes it once the install and the first start have set every key. */
const AS_V0_1_0_WRITES = `{
  "zone": "America/Vancouver",
  "briefTime": "08:00",
  "quietHours": [
    "22:00",
    "08:00"
  ],
  "pingsPerDay": 3,
  "danielUserId": "100000000000000001",
  "guildId": "100000000000000002",
  "channels": {
    "brief": "100000000000000003",
    "needsYou": "100000000000000004",
    "chat": "100000000000000005",
    "activity": "100000000000000006"
  },
  "harness": "opencode",
  "model": {
    "opencode": "claude-agent/sonnet",
    "claude-code": "sonnet"
  },
  "maxModelSessions": 1,
  "turnTimeoutSeconds": 180,
  "releaseRepo": "Chan-Software-Services/bumbo"
}
`;

// An update may be rolled back to v0.1.0, which refuses a settings file with a key it does not know.
describe("the settings of v0.1.0", () => {
  it("are read as they stand", () => {
    const home = freshHome();
    write(home, "settings/bumbo.json", AS_V0_1_0_WRITES);

    expect(openedHome(home).settings).toEqual(JSON.parse(AS_V0_1_0_WRITES));
  });

  it("have every key of the ones written now, in the same shape", () => {
    const home = openedHome(freshHome());

    home.save(JSON.parse(AS_V0_1_0_WRITES));

    expect(read(home.dir, "settings/bumbo.json")).toBe(AS_V0_1_0_WRITES);
  });
});
