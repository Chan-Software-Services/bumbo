# 0004: The engine is the only writer

Date: 2026-12-18

## Status

Accepted.

## Context

If sessions wrote the records themselves, the records would be safe only while no two sessions ran at once.
Daniel also has to be able to change the list when no model can run.

## Decision

- Only the engine writes the records.
  A button, a menu, a slash command and a session's tools all go through it.
- Model sessions wait in one job queue that runs at most `maxModelSessions` at once, a setting that defaults to 1.
- Daniel's turns come before the engine's own jobs, and within a priority the order is by arrival.
  The turns of one thread run one at a time.
- The self-check that an update waits for goes before every turn that waits, since the update gives it only so long.
- Buttons, menus and slash commands never enter the queue: code answers them within Discord's three seconds.

## Consequences

- The cap on sessions is a matter of cost and speed, never of the records' safety.
- A message sent while Bumbo is busy waits its turn.
- A command line tool that opens the database will refuse while the service runs, and whatever needs the running engine will be a slash command.
