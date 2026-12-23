# 0004: The engine is the only writer

Date: 2026-12-18

## Status

Accepted.

## Context

If sessions wrote the records themselves, the records would be safe only while no two sessions ran at once.
Daniel also has to be able to change the list when no model can run.

## Decision

- Only the engine writes the records.
  A button, a menu and a slash command all go through it, and a session's tools will too.
- Model sessions will wait in one job queue that runs at most `maxModelSessions` at once, a setting that defaults to 1.
- Daniel's turns will come before the engine's own jobs, and within a priority the order will be by arrival.
  The turns of one thread will run one at a time.
- Buttons, menus and slash commands never enter the queue: code answers them within Discord's three seconds.

## Consequences

- The cap on sessions is a matter of cost and speed, never of the records' safety.
- A message sent while Bumbo is busy will wait its turn, once messages are answered.
- A command line tool that opens the database will refuse while the service runs, and whatever needs the running engine will be a slash command.
