# 0012: Bumbo installs each release by itself

Date: 2026-12-28

## Status

Accepted.
It replaces 0007.

## Context

0007 had each release wait on the host for Daniel's tap, so that nothing changed there without their word.
Daniel approves each release before it is published, so the tap was a second yes to the same thing, and they asked for it to go.
Its other reasons stand: a release that does not start takes Bumbo down with it, with nobody near the host to put it right.
A host may sleep at any time, and a Mac with its lid closed wakes for moments only.

## Decision

- A release is a git tag `vX.Y.Z` that CI turns into a GitHub release.
  Publishing one installs it: Daniel's approval of the release is the only one, and there is no switch on the host.
- The engine looks for a newer release while the host is awake, and begins its update by itself.
- A supervisor, a separate process outside the engine, installs it beside the running one, copies the database, switches, and waits for the new release's self-check.
  When the check fails or does not come, it puts the previous release and database back by itself.
- A sleep of the host is no failure of a release: the supervisor's wait for the self-check counts awake minutes only, and an update that failed over a sleep is begun again, unless the new release failed its probe.
- An update that failed before the new release ran, or over a sleep, is begun again by itself, three times in all.
  A release that ran and failed with the host awake is not, and Daniel gets one card that says why, with Try again, or Install anyway when only the model's check failed.
- An update that Bumbo saw begin and whose end it never read, since another update had taken its place, counts as one of the three, whatever ended it, and no card tells of it.
  When the later update is to another release, the release that runs is not counted, and one that may have been in, and been left by hand since, is not begun again: the later update went from it, or its self-check file names an update other than the last one of that release whose end Bumbo told of.
- A release that changes what only the install may write does not go in by itself, nor does any on a host where Bumbo's service, or its right to start and stop it, is not as the install leaves it.
  Daniel gets one card with the commands.
  On a Mac, Bumbo's user is given no right to write those files, which would make it root (0011).
- `bumbo update <tag>` in a terminal is the fallback when Bumbo is down.

## Consequences

- Whoever can publish a release in the repository can change what runs on the host.
- A release that is not to be installed is not published.
- A release that failed is followed by a new version, never by the same tag moved.
- Rolling back to a release Daniel already approved needs no new approval.
- Every release must leave the home and the database readable by the one before it.
- What holds a release is a change to the files that only the install may write, or a fault in how the host has Bumbo's service.
  A release whose install has something new to do as administrator changes one of those files too, if only a comment in it.
- An update that stands still while Bumbo is down is told to nobody.
- A change to what the install writes costs Daniel a step at the host, so it is made only when it must be.
- The first meeting of a change with the real Discord is a release Daniel approved, where 0008 says one they tap.
- The harness versions are part of a release, and Claude Code's own updating is off.
