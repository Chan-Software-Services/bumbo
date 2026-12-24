import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { commit, git } from "../../src/home/git.ts";
import { createHome, openHome } from "../../src/home/home.ts";
import { openTodo } from "../../src/todo/todo.ts";
import { emptyDir } from "../support/home.ts";

const CHECKOUT = fileURLToPath(new URL("../..", import.meta.url));
const HAND_KEPT = readFileSync(new URL("../fixtures/hand-kept-today.md", import.meta.url), "utf8");

function tracked(path: string): string {
  return readFileSync(join(CHECKOUT, path), "utf8");
}

/** A made-up checkout with one commit and no tag, holding the install script. */
function untaggedCheckout(): string {
  const dir = emptyDir();
  git(dir, "init", "--quiet", "--initial-branch=main");
  mkdirSync(join(dir, "deploy"));
  cpSync(join(CHECKOUT, "deploy/install.sh"), join(dir, "deploy/install.sh"));
  writeFileSync(join(dir, ".nvmrc"), tracked(".nvmrc"));
  commit(dir, "a made-up commit", ["deploy/install.sh", ".nvmrc"]);
  return dir;
}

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

/**
 * Runs one of the script's `bumbo_*` functions as the script's `as_bumbo` does, in a shell of its
 * own, for a made-up user whose `HOME` is `userHome`.
 */
function asBumbo(userHome: string, fn: string, args: string[], input = "") {
  const [body] =
    new RegExp(`^${fn}\\(\\) \\{$[\\s\\S]*?^\\}$`, "m").exec(tracked("deploy/install.sh")) ?? [];
  if (!body) throw new Error(`deploy/install.sh has no function ${fn}`);
  return spawnSync("bash", ["-eu", "-o", "pipefail", "-c", `${body}\n${fn} "$@"`, fn, ...args], {
    env: { ...env, HOME: userHome },
    input,
    encoding: "utf8",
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

describe("deploy/install.sh's words", () => {
  it("asks for the bot token in the words that have Daniel reset it first", () => {
    expect(tracked("deploy/install.sh")).toContain(
      "'Bot token (press Reset Token in the Discord developer portal first and paste the new one here only):'",
    );
  });

  it("looks in the journal for the words the Discord door says of a bot in no server", () => {
    const [, words] = /^NO_SERVER='(.+)'$/m.exec(tracked("deploy/install.sh")) ?? [];

    expect(words).toBeTruthy();
    expect(tracked("src/door/discord/discord.ts")).toContain(`"${words}: `);
  });
});

describe("deploy/install.sh as the user bumbo", () => {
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

    openTodo(openHome(home), () => new Date("2026-12-29T03:00:00Z")).import(HAND_KEPT);

    expect(asBumbo(userHome, "bumbo_imported", [])).toMatchObject({ status: 0, stderr: "" });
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

  it("is not told that it passed by the words of a failure", () => {
    const detail = 'It said "model": true and "probe": "pass", and neither was so.';

    expect(passed({ model: false, probe: "skipped", detail })).toBe(false);
  });
});

// Each of these ends before the script asks who runs it; as root it would go on to install.
describe.skipIf(process.getuid?.() === 0)("deploy/install.sh", () => {
  it("says what git says of a checkout that is none, and not that a tag is missing", () => {
    const dir = emptyDir();
    mkdirSync(join(dir, "deploy"));
    cpSync(join(CHECKOUT, "deploy/install.sh"), join(dir, "deploy/install.sh"));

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

    expect(stderr).toContain("Usage: sudo ./deploy/install.sh [--import <file>] [--ci]");
    expect(status).toBe(2);
  });
});
