// The names of OpenCode's session databases, one a week: the adapter writes them and the daily
// prune deletes them.

/** The database of an ISO 8601 week, written as `2026-W53`. */
export const weekDatabase = (week: string): string => `opencode-${week}.db`;

/** A week database, or one of the files SQLite keeps beside it. Its group is the database. */
export const WEEK_DATABASE_FILE = /^(opencode-\d{4}-W\d{2}\.db)(-wal|-shm)?$/;
