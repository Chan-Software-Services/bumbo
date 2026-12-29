# Architecture decision records

One file per decision, named `YYYY-MM-DD-short-title.md` by the day it is taken.
The first twelve are numbered instead, `NNNN-short-title.md`, and keep their names.
A record is not rewritten when a decision changes: a new record replaces it, and the old one's status says which.

## Format

```markdown
# The decision in a few words

Date: YYYY-MM-DD

## Status

Accepted, or "Replaced by" and the record that does.

## Context

What forced a choice.

## Decision

What was chosen.

## Consequences

What follows, the costs included.
```

The words used are those of [`CONTEXT.md`](../../CONTEXT.md).

## Records

- [0001](0001-typescript-on-node-24.md): TypeScript on Node 24, with no build step.
- [0002](0002-own-os-user-and-home.md): Bumbo has its own OS user and home.
- [0003](0003-sqlite-for-engine-state-plain-files-for-daniels-words.md): SQLite for the engine's state, plain files for Daniel's words.
- [0004](0004-engine-is-the-only-writer.md): The engine is the only writer.
- [0005](0005-origin-taint-and-closed-ways-out.md): Origin, taint and a closed list of ways out.
- [0006](0006-harness-port-opencode-first-claude-code-switch.md): A harness port, OpenCode first, Claude Code one switch away.
- [0007](0007-releases-by-tap-with-supervisor-rollback.md): Releases reach the host by a tap, and a supervisor rolls back.
- [0008](0008-live-discord-only-before-the-install.md): The real Discord is tested only before the install.
- [0009](0009-awaited-self-check-goes-first.md): An update's self-check goes first.
- [0010](0010-host-and-door-are-ports.md): The host and the door are ports.
- [0011](0011-own-os-user-and-home-on-either-host.md): Bumbo has its own OS user and home, on either host.
- [0012](0012-releases-install-themselves.md): Bumbo installs each release by itself.
- [2026-12-29](2026-12-29-messages-are-taken-in-once.md): Messages are taken in once, and what was missed is caught up.
