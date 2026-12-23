import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

const script = fileURLToPath(new URL("../../scripts/check-no-records.ts", import.meta.url));

// Every shape the check refuses is built here from pieces, so that this file passes the check.
const tokenShape = ["M".repeat(24), "G".repeat(6), "x".repeat(38)].join(".");
const olderTokenShape = [`N${"a".repeat(23)}`, "b".repeat(6), "c".repeat(27)].join(".");
const keyHeader = (kind: string) => ["-----BEGIN ", kind, "PRIVATE", " KEY-----"].join("");
const marker = ["made-up", "record", "marker"].join(" ");

// Git takes the repository from GIT_* variables when a hook sets them, over the working directory.
const env = Object.fromEntries(
  Object.entries(process.env).filter(
    ([name]) => !name.startsWith("GIT_") && name !== "BUMBO_MARKERS_FILE",
  ),
);

const made: string[] = [];

afterEach(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function makeDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "bumbo-check-"));
  made.push(dir);
  return dir;
}

function write(dir: string, path: string, content: string | Buffer): void {
  mkdirSync(dirname(join(dir, path)), { recursive: true });
  writeFileSync(join(dir, path), content);
}

function git(dir: string, ...args: string[]): void {
  execFileSync("git", args, { cwd: dir, env, stdio: "pipe" });
}

function makeRepo(files: Record<string, string | Buffer>): string {
  const dir = makeDir();
  git(dir, "init", "--quiet");
  for (const [path, content] of Object.entries(files)) write(dir, path, content);
  git(dir, "add", "--all", "--force");
  return dir;
}

function check(cwd: string, extraEnv: Record<string, string> = {}) {
  const run = spawnSync(process.execPath, [script], {
    cwd,
    env: { ...env, ...extraEnv },
    encoding: "utf8",
  });
  return { status: run.status, output: run.stdout + run.stderr };
}

function markersFile(content: string): string {
  const path = join(makeDir(), "markers.json");
  writeFileSync(path, content);
  return path;
}

const cleanTree = {
  ".github/workflows/ci.yml": "on: push\n",
  ".gitignore": "node_modules/\n",
  ".nvmrc": "24.24.0\n",
  "CONTEXT.md": "# Words\n",
  "README.md": "# Bumbo\n",
  "bin/bumbo": "#!/bin/sh\n",
  "biome.json": "{}\n",
  "deploy/pins.json": "{}\n",
  "docs/adr/README.md": "# ADRs\n",
  "package-lock.json": "{}\n",
  "package.json": "{}\n",
  "scripts/tool.ts": "export {};\n",
  "src/main.ts": "export {};\n",
  "test/fixtures/todo/2026-01-01.md": "# To-do: made up\n",
  "tsconfig.json": "{}\n",
  "vitest.config.ts": "export default {};\n",
};

describe("check-no-records", () => {
  it("passes a tree of allowed paths, day files under test/fixtures/ included", () => {
    const result = check(makeRepo(cleanTree));

    expect(result.output).toContain("16 tracked files");
    expect(result.status).toBe(0);
  });

  it("judges only tracked files", () => {
    const repo = makeRepo(cleanTree);
    write(repo, "notes.txt", tokenShape);

    expect(check(repo).status).toBe(0);
  });

  it("judges the whole repository from a directory inside it", () => {
    const repo = makeRepo({ ...cleanTree, "notes.txt": "stray\n" });

    expect(check(join(repo, "src")).output).toContain("notes.txt: outside the allowed paths");
  });

  it.each(["notes.txt", "todo.md", "records/list.md"])(
    "refuses %s, which lies outside the allowed paths",
    (path) => {
      const result = check(makeRepo({ ...cleanTree, [path]: "made up\n" }));

      expect(result.output).toContain(`${path}: outside the allowed paths`);
      expect(result.status).toBe(1);
    },
  );

  it.each([
    "todo/2026-01-01.md",
    "docs/todo/2026-01-01.md",
    "test/todo/2026-01-01.md",
    "docs/my-todo/2026-01-01.md",
    "docs/Todo/2026-01-01.MD",
  ])("refuses the day file %s", (path) => {
    const result = check(makeRepo({ ...cleanTree, [path]: "made up\n" }));

    expect(result.output).toContain(`${path}: a day file outside test/fixtures/`);
    expect(result.status).toBe(1);
  });

  it.each([
    "test/fixtures/bumbo.db",
    "src/bumbo.db-wal",
    "src/bumbo.db-shm",
    "src/bumbo.db.restore.partial",
    "src/bumbo.db.partial-wal",
    "src/bumbo.db.restore.partial-shm",
    "src/bumbo.db.bak",
    "src/BUMBO.DB",
    "src/bumbo.sqlite",
  ])("refuses the database file %s", (path) => {
    const result = check(makeRepo({ ...cleanTree, [path]: "made up\n" }));

    expect(result.output).toContain(`${path}: a database file`);
    expect(result.status).toBe(1);
  });

  it.each([
    ".env",
    "src/.env.local",
    "deploy/secrets.env",
    "src/secrets.env.bak",
    "src/.ENV",
    "src/.envrc",
  ])("refuses the environment file %s", (path) => {
    const result = check(makeRepo({ ...cleanTree, [path]: "NAME=made-up\n" }));

    expect(result.output).toContain(`${path}: an environment file`);
    expect(result.status).toBe(1);
  });

  it.each([
    ["a Discord bot token", tokenShape],
    ["an older, shorter Discord bot token", olderTokenShape],
    [
      "a Discord bot token with a longer id",
      `O${tokenShape.slice(1, 24)}zz${tokenShape.slice(24)}`,
    ],
    ["a Discord bot token after an escaped newline", `started\\n${tokenShape}`],
    ["a Discord bot token after a URL's escape", `token%3D${tokenShape}`],
  ])("refuses %s and does not print it", (_name, token) => {
    const result = check(
      makeRepo({ ...cleanTree, "src/main.ts": `// one\nconst t = "${token}";\n` }),
    );

    expect(result.output).toContain("src/main.ts:2: a Discord bot token");
    expect(result.output).not.toContain(token);
    expect(result.status).toBe(1);
  });

  it.each([
    ["little", Buffer.from(tokenShape, "utf16le")],
    ["big", Buffer.from(tokenShape, "utf16le").swap16()],
  ])("refuses a token in a UTF-16 %s-endian file", (_end, content) => {
    const result = check(makeRepo({ ...cleanTree, "docs/notes.md": content }));

    expect(result.output).toContain("docs/notes.md:1: a Discord bot token");
    expect(result.status).toBe(1);
  });

  it.each(["", "RSA ", "OPENSSH ", "EC ", "ENCRYPTED "])(
    "refuses a %sprivate key header",
    (kind) => {
      const result = check(makeRepo({ ...cleanTree, "docs/key.md": `${keyHeader(kind)}\n` }));

      expect(result.output).toContain("docs/key.md:1: a private key header");
      expect(result.status).toBe(1);
    },
  );

  it("refuses a marker from the file BUMBO_MARKERS_FILE names, and does not print it", () => {
    const repo = makeRepo({ ...cleanTree, "README.md": `# Bumbo\n\nThe ${marker} is here.\n` });
    const markers = markersFile(JSON.stringify({ markers: ["another one", marker] }));

    const result = check(repo, { BUMBO_MARKERS_FILE: markers });

    expect(result.output).toContain("README.md:3: marker 2 of the markers file");
    expect(result.output).not.toContain(marker);
    expect(result.status).toBe(1);
  });

  it("refuses a marker in a path, without printing it", () => {
    const repo = makeRepo({ ...cleanTree, "docs/secret-trip.md": "made up\n" });
    const markers = markersFile(JSON.stringify({ markers: ["secret-trip"] }));

    const result = check(repo, { BUMBO_MARKERS_FILE: markers });

    expect(result.output).toContain("docs/<marker 1>.md: marker 1 of the markers file in the path");
    expect(result.output).not.toContain("secret-trip");
    expect(result.status).toBe(1);
  });

  it("looks for no marker when BUMBO_MARKERS_FILE is unset", () => {
    const repo = makeRepo({ ...cleanTree, "README.md": `The ${marker} is here.\n` });

    expect(check(repo).status).toBe(0);
  });

  it.each([
    ["is not there", null],
    // A parser's own message quotes the text around the error, which here is a marker.
    ["is not JSON", '{"markers":["xyzzy",]}'],
    ["has no markers list", "{}"],
    ["has a marker that is not a string", '{"markers":["xyzzy",7]}'],
    ["has an empty marker", '{"markers":["xyzzy",""]}'],
  ])("fails when the markers file %s, without printing a marker", (_name, content) => {
    const markers = content === null ? join(makeDir(), "none.json") : markersFile(content);

    const result = check(makeRepo(cleanTree), { BUMBO_MARKERS_FILE: markers });

    expect(result.output).toContain("BUMBO_MARKERS_FILE");
    expect(result.output).not.toContain("xyzzy");
    expect(result.status).toBe(1);
  });

  it("refuses what is staged when the working copy has since been cleaned", () => {
    const repo = makeRepo({ ...cleanTree, "src/main.ts": `${tokenShape}\n` });
    write(repo, "src/main.ts", "export {};\n");

    const result = check(repo);

    expect(result.output).toContain("src/main.ts:1: a Discord bot token");
    expect(result.status).toBe(1);
  });

  it("refuses what is in the working copy of a tracked file before it is staged", () => {
    const repo = makeRepo(cleanTree);
    write(repo, "src/main.ts", `${tokenShape}\n`);

    const result = check(repo);

    expect(result.output).toContain("src/main.ts:1: a Discord bot token");
    expect(result.status).toBe(1);
  });

  it("passes when a tracked file is deleted but the deletion is not staged", () => {
    const repo = makeRepo(cleanTree);
    unlinkSync(join(repo, "src/main.ts"));

    expect(check(repo).status).toBe(0);
  });

  it("reads a symlink's target, not the file it points at", () => {
    const repo = makeRepo(cleanTree);
    const outside = join(makeDir(), "outside.txt");
    writeFileSync(outside, `${tokenShape}\n`);
    symlinkSync(outside, join(repo, "docs/link"));
    symlinkSync(`../${tokenShape}`, join(repo, "docs/bad-link"));
    git(repo, "add", "--all");

    const result = check(repo);

    expect(result.output).toContain("docs/bad-link:1: a Discord bot token");
    expect(result.output).not.toContain("docs/link:");
    expect(result.status).toBe(1);
  });

  it("names every refusal at once", () => {
    const result = check(
      makeRepo({ ...cleanTree, "notes.txt": `${keyHeader("")}\n`, "src/.env": "A=1\n" }),
    );

    expect(result.output).toContain("notes.txt: outside the allowed paths");
    expect(result.output).toContain("notes.txt:1: a private key header");
    expect(result.output).toContain("src/.env: an environment file");
  });
});
