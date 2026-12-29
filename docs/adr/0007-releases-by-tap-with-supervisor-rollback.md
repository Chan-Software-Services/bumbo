# 0007: Releases reach the host by a tap, and a supervisor rolls back

Date: 2026-12-18

## Status

Replaced by 0012.

## Context

Daniel may be far from the host, with Discord as the only way in.
A release that does not start takes Bumbo down with it, so a rollback button on a card would be out of reach.
Harnesses that update themselves would change what runs with nobody's approval.

## Decision

- A release will be a git tag `vX.Y.Z` that CI turns into a GitHub release.
- The updater will offer each newer release as a card naming its tag and commit, with Update and Not now.
  It reaches the host only on Daniel's tap.
- A supervisor, a separate process outside the engine, will install it beside the running one, copy the database, switch, and wait for the new release's self-check.
  When the check fails or does not come, it will put the previous release and database back by itself.
- A failed update will be reported on a card that says why.
  While the previous release is the one running, the card will have a button: Install anyway when only the model's check failed, Try again for every other failure.
- `bumbo update <tag>` in a terminal will be the fallback when Bumbo is down.

## Consequences

- Rolling back to a release Daniel already approved needs no new approval.
- Every release must leave the home and the database readable by the one before it.
- The harness versions are part of a release, and their own updating is off.
