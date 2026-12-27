import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, cpSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { emptyDir } from "../support/home.ts";

const CHECKOUT = fileURLToPath(new URL("../..", import.meta.url));
const WRAPPER = join(CHECKOUT, "bin/bumbo");

/** A stand-in for Node at `path`, which prints what it was run with. */
function stubNode(path: string): string {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, '#!/usr/bin/env bash\nprintf "argument=%s\\n" "$@"\n');
  chmodSync(path, 0o755);
  return path;
}

/** Runs the wrapper at `path` with `args`, in an environment that holds `env`. */
function wrapper(path: string, args: string[], env: Record<string, string> = {}): string[] {
  const output = execFileSync(path, args, {
    env: { PATH: process.env.PATH, ...env },
    encoding: "utf8",
  });
  return output.trimEnd().split("\n");
}

describe("bin/bumbo", () => {
  it("runs the command with the Node it is given", () => {
    const node = stubNode(join(emptyDir(), "node"));

    const lines = wrapper(WRAPPER, ["todo", "import", "a file.md"], { BUMBO_NODE: node });

    expect(lines).toEqual([
      `argument=${join(CHECKOUT, "src/cli/main.ts")}`,
      "argument=todo",
      "argument=import",
      "argument=a file.md",
    ]);
  });

  it("is the command: with a real Node and no secrets, it exits 1 naming the file", () => {
    const home = emptyDir();

    const ran = spawnSync(WRAPPER, ["run"], {
      env: { PATH: process.env.PATH, HOME: home, BUMBO_NODE: process.execPath },
      encoding: "utf8",
    });

    expect(ran.stderr.trimEnd().split("\n")).toEqual([
      `${home}/.config/bumbo/secrets.env: DISCORD_TOKEN: the file is missing`,
    ]);
    expect(ran.stdout).toBe("");
    expect(ran.status).toBe(1);
  });

  it.each(["linux-x64", "darwin-arm64"])(
    "runs its own release with the host's pinned Node for %s, through the link the install makes",
    (build) => {
      const host = emptyDir();
      const release = join(host, "app/releases/v0.1.0");
      mkdirSync(join(release, "bin"), { recursive: true });
      cpSync(WRAPPER, join(release, "bin/bumbo"));
      cpSync(join(CHECKOUT, ".nvmrc"), join(release, ".nvmrc"));
      const pinned = readFileSync(join(CHECKOUT, ".nvmrc"), "utf8").trim();
      stubNode(join(host, `app/runtime/node-v${pinned}-${build}/bin/node`));
      // What an earlier release pinned, and one that is being fetched, are not it.
      mkdirSync(join(host, `app/runtime/node-v1.2.3-${build}/bin`), { recursive: true });
      mkdirSync(join(host, `app/runtime/node-v${pinned}-${build}.partial`), { recursive: true });
      symlinkSync(release, join(host, "app/current"));
      mkdirSync(join(host, ".local/bin"), { recursive: true });
      symlinkSync(join(host, "app/current/bin/bumbo"), join(host, ".local/bin/bumbo"));

      const lines = wrapper(join(host, ".local/bin/bumbo"), ["run"]);

      expect(lines).toEqual([`argument=${join(release, "src/cli/main.ts")}`, "argument=run"]);
    },
  );
});
