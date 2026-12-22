// Fails when a tracked file looks like a record or a secret: this repository is public and holds neither.
// It judges both what is staged and the working copy of every tracked file, so that it gives the same
// answer before a commit as in CI. It never prints what it matched.
import { execFileSync } from "node:child_process";
import { lstatSync, readFileSync, readlinkSync } from "node:fs";
import { basename, join } from "node:path";

const ALLOWED_DIRECTORIES = [".github/", "bin/", "deploy/", "docs/", "scripts/", "src/", "test/"];
const ALLOWED_ROOT_FILES = new Set([
  ".gitignore",
  ".nvmrc",
  "biome.json",
  "CONTEXT.md",
  "README.md",
  "package.json",
  "package-lock.json",
  "tsconfig.json",
  "vitest.config.ts",
]);

const DAY_FILE = /todo\/\d{4}-\d{2}-\d{2}\.md/i;
// A database with SQLite's side files and the copies an update or a person makes of it.
const DATABASE_FILE = /\.(db|sqlite)(-wal|-shm|-journal|\.restore|\.partial|\.bak)*$/i;
const ENVIRONMENT_FILE = /\.env($|\.|rc$)/i;

interface Needle {
  name: string;
  // What stands for a match in a path that is printed.
  hidden: string;
  pattern: RegExp;
}

const SHAPES: Needle[] = [
  {
    name: "a Discord bot token",
    hidden: "<token>",
    // A token often follows an escape such as %3D or a written \n, so nothing is asked of what precedes it.
    pattern: /[MNO][\w-]{22,27}\.[\w-]{6}\.[\w-]{27,}/g,
  },
  {
    name: "a private key header",
    hidden: "<key header>",
    pattern: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY( BLOCK)?-----/g,
  },
];

function markers(path: string | undefined): Needle[] {
  if (!path) return [];
  let list: unknown;
  try {
    list = JSON.parse(readFileSync(path, "utf8"))?.markers;
  } catch {
    // A parser's own message quotes the text around its error, which may be a marker.
    throw new Error("BUMBO_MARKERS_FILE cannot be read as JSON.");
  }
  if (!Array.isArray(list) || !list.every((entry) => typeof entry === "string" && entry !== "")) {
    throw new Error(
      'BUMBO_MARKERS_FILE must hold {"markers": [...]}, a list of non-empty strings.',
    );
  }
  return list.map((marker: string, index) => ({
    name: `marker ${index + 1} of the markers file`,
    hidden: `<marker ${index + 1}>`,
    pattern: new RegExp(marker.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "g"),
  }));
}

function pathProblems(path: string): string[] {
  const problems: string[] = [];
  const allowed =
    ALLOWED_ROOT_FILES.has(path) || ALLOWED_DIRECTORIES.some((dir) => path.startsWith(dir));
  if (!allowed) problems.push("outside the allowed paths");
  if (DAY_FILE.test(path) && !path.startsWith("test/fixtures/")) {
    problems.push("a day file outside test/fixtures/");
  }
  if (DATABASE_FILE.test(path)) problems.push("a database file");
  if (ENVIRONMENT_FILE.test(basename(path))) problems.push("an environment file");
  return problems;
}

function git(cwd: string, ...args: string[]): Buffer {
  return execFileSync("git", args, { cwd, maxBuffer: Number.POSITIVE_INFINITY });
}

// A symlink is tracked as its target's name, so that name is what is read, never the file behind it.
function workingCopy(file: string): string | null {
  const stat = lstatSync(file, { throwIfNoEntry: false });
  if (stat?.isSymbolicLink()) return readlinkSync(file);
  return stat?.isFile() ? readFileSync(file, "utf8") : null;
}

function main(): number {
  const needles = [...SHAPES, ...markers(process.env.BUMBO_MARKERS_FILE)];
  const root = git(process.cwd(), "rev-parse", "--show-toplevel").toString().trimEnd();
  const problems = new Set<string>();
  const paths = new Set<string>();

  // Each entry is "<mode> <object> <stage>\t<path>", ended by a NUL.
  for (const entry of git(root, "ls-files", "--stage", "-z").toString().split("\0")) {
    if (entry === "") continue;
    const tab = entry.indexOf("\t");
    const [mode, object = ""] = entry.slice(0, tab).split(" ");
    const path = entry.slice(tab + 1);
    paths.add(path);
    // A path may itself hold what was matched.
    const shown = needles.reduce(
      (text, { pattern, hidden }) => text.replace(pattern, hidden),
      path,
    );

    for (const problem of pathProblems(path)) problems.add(`${shown}: ${problem}`);
    for (const { name, pattern } of needles) {
      if (path.match(pattern)) problems.add(`${shown}: ${name} in the path`);
    }

    // A submodule's entry names a commit of another repository, which has no content here.
    if (mode === "160000") continue;
    const staged = git(root, "cat-file", "blob", object).toString();
    for (const content of [staged, workingCopy(join(root, path))]) {
      if (content === null) continue;
      // UTF-16 text reads as what it says once its NULs are gone.
      const text = content.replaceAll("\0", "");
      for (const { name, pattern } of needles) {
        const at = text.search(pattern);
        if (at >= 0) problems.add(`${shown}:${text.slice(0, at).split("\n").length}: ${name}`);
      }
    }
  }

  if (problems.size === 0) {
    console.log(`check-no-records: ${paths.size} tracked files, none a record or a secret.`);
    return 0;
  }
  for (const problem of problems) console.error(problem);
  console.error(`check-no-records: ${problems.size} problems.`);
  return 1;
}

try {
  process.exitCode = main();
} catch (error) {
  console.error(`check-no-records: ${(error as Error).message}`);
  process.exitCode = 1;
}
