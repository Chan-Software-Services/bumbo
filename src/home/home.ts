import {
  closeSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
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
  // The database is never kept in git.
  "store/",
  // What a write that was cut short leaves beside its file.
  ".*.tmp",
  "",
].join("\n");

// A git that was killed leaves its lock behind, and each one fails every commit until it is gone.
const GIT_LOCKS = ["index.lock", "HEAD.lock", "refs/heads/main.lock"];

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
  /**
   * Replaces the file atomically and commits it, along with any hand edit of the files in `also`.
   * When the commit fails this throws and leaves the file as it was.
   */
  write(path: string, content: string, message: string, also?: string[]): void;
  /**
   * Writes these settings into the settings file and uses them, and what else the file holds, from
   * now on; what `openHome` was given to read over the file still wins over the rest of it. Throws,
   * changing nothing, when any setting is invalid or `openHome`'s `checkIds` refuses an id.
   */
  save(patch: SettingsInput): void;
}

/**
 * Makes a home in `dir`, and returns the files it wrote. It writes only what is missing, so it
 * never overwrites Daniel's words.
 */
export function createHome(dir: string, { soul, settings = {} }: NewHome): string[] {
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
  const missing = Object.entries(files).filter(([path]) => !existsSync(join(dir, path)));
  for (const [path, content] of missing) writeAtomically(join(dir, path), content);
  // Only what was written: an edit of Daniel's is left for the next start to commit. The guard is
  // needed because git takes no paths to mean every path.
  const written = missing.map(([path]) => path);
  if (written.length > 0) commit(dir, "home: create", written);
  return written;
}

/** Throws unless `dir` has a `.git`, as one `createHome` made does. */
export function assertHome(dir: string): void {
  if (!existsSync(join(dir, ".git"))) throw new Error(`${dir} is not a Bumbo home`);
}

/**
 * The home's settings, with `overrides` read over the file. Throws when any is invalid, or when
 * `checkIds`, which is the door's, refuses an id.
 */
export function readSettings(
  dir: string,
  checkIds: (settings: Settings) => void,
  overrides?: SettingsInput,
): Settings {
  const settings = parseSettings(readFileSync(join(dir, SETTINGS_PATH), "utf8"), overrides);
  checkIds(settings);
  return settings;
}

/**
 * Opens the home. Its settings are read as `readSettings` does, which throws before anything
 * changes; a change found uncommitted is committed, and `INDEX.md` is written again when it is
 * missing or out of date.
 *
 * It removes git's lock files, so the caller holds the store's lock: no other engine may be writing.
 */
export function openHome(
  dir: string,
  checkIds: (settings: Settings) => void,
  overrides?: SettingsInput,
): Home {
  assertHome(dir);
  let settings = readSettings(dir, checkIds, overrides);
  makeDirectories(dir);
  for (const lock of GIT_LOCKS) rmSync(join(dir, ".git", lock), { force: true });
  commit(dir, "recover: uncommitted change found at start", ["."]);

  const home: Home = {
    dir,
    get settings() {
      return settings;
    },
    save: (patch) => {
      // Read anew, since the file is Daniel's to edit while Bumbo runs.
      const saved = readSettings(dir, checkIds, patch);
      const file = `${JSON.stringify(saved, null, 2)}\n`;
      home.write(SETTINGS_PATH, file, `settings: set ${Object.keys(patch).join(", ")}`);
      // What was just set wins over what was read over the file at the start.
      settings = parseSettings(file, { ...overrides, ...patch });
    },
    list: (directory) => readdirSync(join(dir, directory)),
    read: (path) => readFileSync(join(dir, path), "utf8"),
    write: (path, content, message, also = []) => {
      const file = join(dir, path);
      const before = existsSync(file) ? readFileSync(file, "utf8") : undefined;
      writeAtomically(file, content);
      try {
        commit(dir, message, [path, ...also]);
      } catch (error) {
        takeBack(dir, path, before, [path, ...also]);
        const said = (error as { stderr?: string }).stderr?.split("\n")[0] ?? String(error);
        throw new Error(`The home's git commit failed, so nothing was written. ${said}`, {
          cause: error,
        });
      }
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

// The home must not hold a change of Bumbo's that its history lacks.
function takeBack(dir: string, path: string, before: string | undefined, staged: string[]): void {
  if (before === undefined) rmSync(join(dir, path));
  else writeAtomically(join(dir, path), before);
  try {
    git(dir, "reset", "--quiet", "--", ...staged);
  } catch {
    // Only a lock on the index stops this, and then nothing was staged.
  }
}

/** Writes the file so that a crash leaves the old one or the new one whole, never a part of either. */
export function writeAtomically(path: string, content: string): void {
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
