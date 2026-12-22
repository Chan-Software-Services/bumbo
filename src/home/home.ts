import {
  closeSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";
import { commit, git } from "./git.ts";
import { DIRECTORIES, indexText } from "./index.ts";
import {
  checkSettings,
  parseSettings,
  SETTINGS_PATH,
  type Settings,
  type SettingsInput,
} from "./settings.ts";

const GITIGNORE = [
  // The database is backed up by SQLite, never by git.
  "store/",
  // What a write that was cut short leaves beside its file.
  ".*.tmp",
  "",
].join("\n");

export interface NewHome {
  /** The first `SOUL.md`. */
  soul: string;
  settings?: SettingsInput;
}

/** Bumbo's plain files under local git. Every path is relative to the home. */
export interface Home {
  readonly dir: string;
  readonly settings: Settings;
  /** The names in one of the home's directories. */
  list(directory: string): string[];
  read(path: string): string;
  /** Replaces the file atomically and commits it. */
  write(path: string, content: string, message: string): void;
}

/** Makes a home in `dir`. It writes only what is missing, so it never overwrites Daniel's words. */
export function createHome(dir: string, { soul, settings = {} }: NewHome): void {
  const complete = checkSettings(settings);
  mkdirSync(dir, { recursive: true });
  if (!existsSync(join(dir, ".git"))) git(dir, "init", "--quiet", "--initial-branch=main");
  makeDirectories(dir);

  const files = {
    ".gitignore": GITIGNORE,
    "INDEX.md": indexText(),
    "SOUL.md": soul,
    [SETTINGS_PATH]: `${JSON.stringify(complete, null, 2)}\n`,
  };
  for (const [path, content] of Object.entries(files)) {
    if (!existsSync(join(dir, path))) writeAtomically(join(dir, path), content);
  }
  commit(dir, "home: create", Object.keys(files));
}

/**
 * Opens the home at a start. Invalid settings throw before anything changes; a change found
 * uncommitted is committed, and `INDEX.md` is written again.
 */
export function openHome(dir: string): Home {
  if (!existsSync(join(dir, ".git"))) throw new Error(`${dir} is not a Bumbo home`);
  const settings = parseSettings(readFileSync(join(dir, SETTINGS_PATH), "utf8"));
  makeDirectories(dir);
  if (git(dir, "status", "--porcelain") !== "") {
    commit(dir, "recover: uncommitted change found at start", ["."]);
  }

  const home: Home = {
    dir,
    settings,
    list: (directory) => readdirSync(join(dir, directory)),
    read: (path) => readFileSync(join(dir, path), "utf8"),
    write: (path, content, message) => {
      writeAtomically(join(dir, path), content);
      commit(dir, message, [path]);
    },
  };
  const index = indexText();
  if (!existsSync(join(dir, "INDEX.md")) || home.read("INDEX.md") !== index) {
    home.write("INDEX.md", index, "home: index");
  }
  return home;
}

function makeDirectories(dir: string): void {
  for (const directory of DIRECTORIES) mkdirSync(join(dir, directory), { recursive: true });
}

// A crash leaves the old file or the new one whole, never a part of either.
function writeAtomically(path: string, content: string): void {
  const temporary = join(dirname(path), `.${basename(path)}.tmp`);
  const file = openSync(temporary, "w");
  try {
    writeFileSync(file, content);
    fsyncSync(file);
  } finally {
    closeSync(file);
  }
  renameSync(temporary, path);
  // The rename lasts through a power cut only once its directory is synced too.
  const directory = openSync(dirname(path), "r");
  try {
    fsyncSync(directory);
  } finally {
    closeSync(directory);
  }
}
