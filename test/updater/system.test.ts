import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import { pathsOf } from "../../src/cli/paths.ts";
import { type Programs, programs } from "../../src/host/programs.ts";
import { gitSource, systemDisk, systemHost } from "../../src/updater/system.ts";
import { notedHost } from "../support/groups.ts";
import { emptyDir, write } from "../support/home.ts";

const VERSION = "9.9.9";
const nameOf = (nodeBuild: string) => `node-v${VERSION}-${nodeBuild}`;
const NAME = nameOf("linux-x64");

/** A stand-in for a program, which writes its name and what it was run with into where it ran. */
function stub(path: string): void {
  const name = path.split("/").at(-1);
  writeFileSync(path, ["#!/usr/bin/env bash", `echo "${name} $*" >> ran`, ""].join("\n"));
  chmodSync(path, 0o755);
}

/** A made-up Node as nodejs.org serves it: the address of its directory, and its tarball's sum. */
function distribution(name = NAME) {
  const dir = emptyDir();
  const made = emptyDir();
  mkdirSync(join(made, name, "bin"), { recursive: true });
  for (const program of ["node", "npm"]) stub(join(made, name, "bin", program));
  mkdirSync(join(dir, `v${VERSION}`));
  const tarball = join(dir, `v${VERSION}`, `${name}.tar.gz`);
  execFileSync("tar", ["-czf", tarball, "-C", made, name]);
  const sha256 = createHash("sha256").update(readFileSync(tarball)).digest("hex");
  return { url: pathToFileURL(dir).href, sha256 };
}

/**
 * A release that pins the made-up Node, by the sum of its Linux x64 build and by `others`, on a host
 * that has `runtime` beside its releases.
 */
function release(sha256: string, others: Record<string, string> = {}) {
  const root = emptyDir();
  const dir = join(root, "releases/v0.3.0");
  const runtime = join(root, "runtime");
  mkdirSync(join(dir, "deploy"), { recursive: true });
  mkdirSync(runtime);
  const pins = {
    node: { version: VERSION, sha256, ...others },
    opencode: { tag: "v1.0.0", sha256 },
  };
  writeFileSync(join(dir, "deploy/pins.json"), JSON.stringify(pins));
  return { dir, runtime };
}

const never = () => new AbortController().signal;
const ran = (dir: string) => readFileSync(join(dir, "ran"), "utf8").trimEnd().split("\n");

describe("what a release runs on", () => {
  it("is installed with the Node the release pins, fetched when the host has none of it", async () => {
    const { url, sha256 } = distribution();
    const { dir, runtime } = release(sha256);
    const source = gitSource(() => "no repository", runtime, programs(), { dist: url });

    await source.install(dir, never());

    expect(readdirSync(runtime)).toEqual([NAME]);
    expect(ran(dir)).toEqual(["npm ci --omit=dev"]);
  });

  it("is installed with the build of the Node for the host's kind, by that build's sum", async () => {
    const nodeBuild = "darwin-arm64";
    const { url, sha256 } = distribution(nameOf(nodeBuild));
    const { dir, runtime } = release("0".repeat(64), { "sha256-darwin-arm64": sha256 });
    const at = { dist: url, nodeBuild };
    const source = gitSource(() => "no repository", runtime, programs(), at);

    await source.install(dir, never());

    expect(readdirSync(runtime)).toEqual([nameOf(nodeBuild)]);
    expect(ran(dir)).toEqual(["npm ci --omit=dev"]);
  });

  it("is not installed with a Node whose tarball is not the pinned one", async () => {
    const { url } = distribution();
    const { dir, runtime } = release("0".repeat(64));
    const source = gitSource(() => "no repository", runtime, programs(), { dist: url });

    await expect(source.install(dir, never())).rejects.toThrow(
      /^Node 9\.9\.9's tarball has sha256 [0-9a-f]{64}, but deploy\/pins\.json says 0{64}$/,
    );

    expect(existsSync(join(runtime, NAME))).toBe(false);
    expect(existsSync(join(dir, "ran"))).toBe(false);
  });

  it("fetches its Node again over what a fetch that was cut short left", async () => {
    const { url, sha256 } = distribution();
    const { dir, runtime } = release(sha256);
    mkdirSync(join(runtime, `${NAME}.partial`, NAME, "bin"), { recursive: true });
    writeFileSync(join(runtime, `${NAME}.partial`, NAME, "bin/npm"), "half of npm");
    const source = gitSource(() => "no repository", runtime, programs(), { dist: url });

    await source.install(dir, never());

    expect(readdirSync(runtime)).toEqual([NAME]);
    expect(ran(dir)).toEqual(["npm ci --omit=dev"]);
  });

  it("uses the Node the host has, and fetches none", async () => {
    const { dir, runtime } = release("0".repeat(64));
    mkdirSync(join(runtime, NAME, "bin"), { recursive: true });
    for (const program of ["node", "npm"]) stub(join(runtime, NAME, "bin", program));
    const source = gitSource(() => "no repository", runtime, programs(), {
      dist: "file:///nowhere",
    });

    await source.install(dir, never());
    await source.opencode(dir, never());

    expect(ran(dir)).toEqual(["npm ci --omit=dev", "node scripts/fetch-opencode.ts"]);
  });

  it("is not fetched for a release that pins no Node", async () => {
    const { dir, runtime } = release("not a sum");
    const source = gitSource(() => "no repository", runtime, programs(), {
      dist: "file:///nowhere",
    });

    await expect(source.install(dir, never())).rejects.toThrow(
      `${dir}/deploy/pins.json pins no Node`,
    );
  });
});

describe("the clone of a release", () => {
  it("is refused, naming the key, when an id among the settings is none of the door's", async () => {
    const paths = pathsOf(emptyDir());
    mkdirSync(join(paths.home, "settings"), { recursive: true });
    write(paths.home, "settings/bumbo.json", JSON.stringify({ danielUserId: "@daniel" }));
    const ran: string[] = [];
    const noted: Programs = {
      ...programs(),
      run: async (program) => {
        ran.push(program);
        return "";
      },
    };
    const { source } = systemHost(paths, () => {}, notedHost().host, noted);

    // In a function of its own, since the settings may be refused before there is a promise.
    const clone = async () => source.clone("v0.3.0", join(paths.releases, "v0.3.0"), never());

    await expect(clone()).rejects.toThrow("settings/bumbo.json: danielUserId: not a Discord id");
    expect(ran).toEqual([]);
  });
});

describe("the copy of a database", () => {
  /** A database of far more pages than one step of a copy takes. */
  function database(): string {
    const file = join(emptyDir(), "bumbo.db");
    const made = new DatabaseSync(file);
    made.exec("CREATE TABLE cards (text TEXT)");
    const insert = made.prepare("INSERT INTO cards VALUES (?)");
    for (let card = 0; card < 500; card++) insert.run("a card ".repeat(500));
    made.close();
    return file;
  }

  it("holds what the database holds", async () => {
    const from = database();
    const to = join(emptyDir(), "copy.db");

    await systemDisk().copy(from, to, never());

    const copy = new DatabaseSync(to, { readOnly: true });
    expect(copy.prepare("SELECT count(*) AS cards FROM cards").get()).toEqual({ cards: 500 });
    copy.close();
  });

  it("holds a row that is in the database's `-wal` alone, as a killed engine leaves it", async () => {
    const from = database();
    const opened = new DatabaseSync(from);
    opened.exec("PRAGMA journal_mode = WAL; PRAGMA wal_autocheckpoint = 0");
    opened.exec("INSERT INTO cards VALUES ('in the -wal alone')");
    const [main, wal] = [readFileSync(from), readFileSync(`${from}-wal`)];
    // The close moves the row into the one file, so both files are put back as they were.
    opened.close();
    writeFileSync(from, main);
    writeFileSync(`${from}-wal`, wal);
    const to = join(emptyDir(), "copy.db");

    await systemDisk().copy(from, to, never());

    const copy = new DatabaseSync(to, { readOnly: true });
    expect(copy.prepare("SELECT text FROM cards ORDER BY rowid DESC LIMIT 1").get()).toEqual({
      text: "in the -wal alone",
    });
    copy.close();
  });

  it("ends where it is once it is stopped", async () => {
    const from = database();
    const to = join(emptyDir(), "copy.db");

    await expect(systemDisk().copy(from, to, AbortSignal.abort())).rejects.toThrow(
      "the copy was stopped",
    );
  });
});

describe("the restore marker of a database", () => {
  const WINDOW = { from: new Date("2026-11-02T08:00:00Z"), to: new Date("2026-11-02T08:05:00Z") };

  /** A database with the store's `meta` table, as a copy of the store has it. */
  function database(): string {
    const file = join(emptyDir(), "bumbo.db");
    const made = new DatabaseSync(file);
    made.exec("PRAGMA journal_mode = WAL");
    made.exec("CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)");
    made.close();
    return file;
  }

  it("reads back as it was written", () => {
    const file = database();

    systemDisk().mark(file, "attempt-1", WINDOW);

    expect(systemDisk().marker(file)).toBe("attempt-1");
  });

  it("is the last one written", () => {
    const file = database();

    systemDisk().mark(file, "attempt-1", WINDOW);
    systemDisk().mark(file, "attempt-2", WINDOW);

    expect(systemDisk().marker(file)).toBe("attempt-2");
  });

  it("is none in a database that was never marked", () => {
    expect(systemDisk().marker(database())).toBeUndefined();
  });

  it("is read without a change to the database's files", () => {
    const file = database();
    systemDisk().mark(file, "attempt-1", WINDOW);
    systemDisk().checkpoint(file);
    const before = readFileSync(file);

    systemDisk().marker(file);

    expect(readFileSync(file).equals(before)).toBe(true);
  });
});
