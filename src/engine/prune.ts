// The daily prune. What a harness keeps of a session is a cache: a conversation whose session is
// gone replays from its turns, so nothing here need be kept past a week.
import type { Dirent } from "node:fs";
import { lstat, readdir, rm, rmdir } from "node:fs/promises";
import { join } from "node:path";

const DAY = 86_400_000;

/** How long after its last write a session is kept. */
const KEPT = 7 * DAY;

/**
 * How recent a conversation's last turn must be for its session to be resumed. It is a day short of
 * what the prune keeps, so that the prune never takes a session from under the turn using it: the
 * harness would go on writing it, and leave one that holds only the end of the conversation.
 */
export const RESUMABLE = KEPT - DAY;

/** An OpenCode week database, or one of the files SQLite keeps beside it. */
const WEEK_DATABASE = /^(opencode-\d{4}-W\d{2}\.db)(-wal|-shm)?$/;

/** Where the harnesses keep their sessions. */
export interface SessionPaths {
  /**
   * Claude Code's session files, `~/.claude/projects`. Every old file under it is deleted, so it is
   * Bumbo's own user's and never another's.
   */
  claudeCode: string;
  /** The directory of OpenCode's week databases. */
  openCode: string;
}

/** The entries of a directory, which has none when it is not there yet. */
async function entriesOf(directory: string): Promise<Dirent[]> {
  try {
    return await readdir(directory, { withFileTypes: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
}

// A link is judged by itself and never followed.
const writtenAt = async (path: string) => (await lstat(path)).mtimeMs;

/**
 * Deletes the files under `directory` last written before `before`, and each directory that this
 * empties. It says whether it deleted anything, and adds to `failures` what it could not delete.
 */
async function pruneFiles(directory: string, before: number, failures: Error[]): Promise<boolean> {
  let deleted = false;
  for (const entry of await entriesOf(directory)) {
    const path = join(directory, entry.name);
    try {
      if (entry.isDirectory()) {
        if (!(await pruneFiles(path, before, failures))) continue;
        // One that is empty of its own accord may be about to be written to.
        if ((await readdir(path)).length === 0) await rmdir(path);
      } else {
        if ((await writtenAt(path)) >= before) continue;
        await rm(path);
      }
      deleted = true;
    } catch (error) {
      failures.push(error as Error);
    }
  }
  return deleted;
}

// A database is written through its log, so it is as new as the newest of its files.
async function pruneDatabases(directory: string, before: number, failures: Error[]): Promise<void> {
  const databases = new Map<string, string[]>();
  for (const { name } of await entriesOf(directory)) {
    const database = WEEK_DATABASE.exec(name)?.[1];
    if (database === undefined) continue;
    databases.set(database, [...(databases.get(database) ?? []), join(directory, name)]);
  }
  for (const files of databases.values()) {
    try {
      if (Math.max(...(await Promise.all(files.map(writtenAt)))) >= before) continue;
      for (const file of files) await rm(file);
    } catch (error) {
      failures.push(error as Error);
    }
  }
}

/**
 * Deletes every session not written in the 7 days before `now`. What cannot be deleted keeps
 * nothing else: it is thrown once the rest is done.
 */
export async function pruneSessions(paths: SessionPaths, now: Date): Promise<void> {
  const before = now.getTime() - KEPT;
  const failures: Error[] = [];
  const failed = (error: Error) => void failures.push(error);
  await pruneFiles(paths.claudeCode, before, failures).catch(failed);
  await pruneDatabases(paths.openCode, before, failures).catch(failed);
  const [first] = failures;
  if (first) throw new Error(`${failures.length} not deleted, the first: ${first.message}`);
}
