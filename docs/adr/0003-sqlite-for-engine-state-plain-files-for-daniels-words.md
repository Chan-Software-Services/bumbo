# 0003: SQLite for the engine's state, plain files for Daniel's words

Date: 2026-12-18

## Status

Accepted.

## Context

What Daniel writes should stay in files they can read, edit and undo.
The engine's own state needs transactions and keys, so that a trigger fires once and a crash leaves a known place.
A rollback runs an older release on a database a newer one has written.

## Decision

- One database, `home/store/bumbo.db`, in WAL mode, opened once by the engine with `locking_mode=EXCLUSIVE`, so that a second engine fails at start.
- Migrations are numbered SQL files in `src/store/migrations/`, and every release only adds: a `CREATE TABLE`, a plain `CREATE INDEX` or an `ADD COLUMN` that is nullable or has a default, with no `REFERENCES`.
  A release that finds a newer schema runs without migrating, and reads a value it does not know as the safest one it does.
- The day file `todo/YYYY-MM-DD.md` is the truth for that day, and the latest one holds every live to-do.
  Its grammar is exact, parsed and written by `src/todo/format.ts`.
- A write is atomic (a temporary file, fsync, rename) and followed by a git commit in the home by `Bumbo <bumbo@localhost>`.
- Daniel's hand edit is honoured when it parses.
  When it does not, the engine refuses every to-do write and says which line it cannot read.
- The engine's own record of a conversation is to be the truth, and a harness's session a cache.

## Consequences

- Daniel can read and undo every change to the list with git.
- A hand edit that does not parse stops changes to the list until it is fixed or reverted.
- The database is left out of the home's git history, and will be copied with `node:sqlite`'s `backup`.
- No migration may drop, rename or rewrite.
