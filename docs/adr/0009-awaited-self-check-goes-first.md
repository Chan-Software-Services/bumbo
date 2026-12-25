# 0009: An update's self-check goes first

Date: 2026-12-25

## Status

Accepted.

## Context

0004 made the engine the only writer and put Daniel's turns before every job of the engine's own.
The reasons stand: if sessions wrote the records themselves, the records would be safe only while no two sessions ran at once, and Daniel has to be able to change the list when no model can run.

An update gives the new release's self-check only so long, and rolls the release back when none comes.
The messages that wait at that start can use up the whole of that wait, so a healthy release would be rolled back.

## Decision

- Only the engine writes the records.
  A button, a menu, a slash command and a session's tools all go through it.
- Model sessions wait in one job queue that runs at most `maxModelSessions` at once, a setting that defaults to 1.
- Daniel's turns come before the engine's own jobs, and within a priority the order is by arrival.
  The turns of one thread run one at a time.
- One exception: at a start that a running update waits on, the self-check goes before every turn that waits.
  Every other self-check goes behind Daniel's turns.
- Code answers or defers buttons, menus and slash commands within Discord's three seconds.
  Of them only `/harness set` and `/bumbo walk` wait in the queue, for the self-check and the walk they ask for.

## Consequences

- The cap on sessions is a matter of cost and speed, never of the records' safety.
- A message sent while Bumbo is busy waits its turn.
- A message sent around an update can wait about 6 minutes, since each of the check's two turns may take the 3 minutes that `turnTimeoutSeconds` allows unless it is set otherwise.
- With `maxModelSessions` at 1, a broken release is caught before a session of it answers a message.
- A command line tool that opens the database will refuse while the service runs, and whatever needs the running engine will be a slash command.
