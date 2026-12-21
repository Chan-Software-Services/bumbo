# 0007: Releases reach the host by a tap, and a supervisor rolls back

Date: 2026-12-18

## Status

Accepted.

## Context

Daniel may be far from the host, with Discord as the only way in.
A release that does not start takes the bot down with it, so a roll-back button on a card would be out of reach.
Harnesses that update themselves would change what runs with nobody's approval.

## Decision

- A release is a git tag `vX.Y.Z` that CI turns into a GitHub release.
- The updater offers each newer release as a card naming its tag and commit, with Update and Not now.
  It reaches the host only on Daniel's tap.
- A supervisor, a separate process outside the engine, installs it beside the running one, copies the database, switches, and waits for the new release's self-check.
  When the check fails or does not come, it puts the previous release and database back by itself.
- A failed update is reported on a card that says why, with a button to try again when the previous release is the one running.
- `bumbo update <tag>` in a terminal is the fallback when the bot is down.

## Consequences

- Rolling back to a release Daniel already approved needs no new approval.
- Every release must leave the home and the database readable by the one before it.
- The harness versions are part of a release, and their own updating is off.
