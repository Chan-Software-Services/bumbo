import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { commit, git } from "../../src/home/git.ts";
import { emptyDir } from "../support/home.ts";

const CHECKOUT = fileURLToPath(new URL("../..", import.meta.url));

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

/** Runs the checkout's install script, with nothing of a git hook's in its environment. */
function install(checkout: string, args: string[]) {
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([name]) => !name.startsWith("GIT_")),
  );
  return spawnSync("bash", [join(checkout, "deploy/install.sh"), ...args], {
    env,
    encoding: "utf8",
  });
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

// Each of these ends before the script asks who runs it; as root it would go on to install.
describe.skipIf(process.getuid?.() === 0)("deploy/install.sh", () => {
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
