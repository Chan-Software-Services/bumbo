# 0010: The host and the door are ports

Date: 2026-12-27

## Status

Accepted.

## Context

Bumbo was built for one Linux host and one way to talk.
Daniel now installs it on a MacBook, may change machines again, and asked for a port and adapters for the host and for the doors.

## Decision

- What Bumbo asks of the machine it runs on goes through the host port in `src/host/`: the service and an update's supervisor, the processes it started, the clock, the checks of `bumbo doctor`, and which builds of Node and OpenCode it runs.
  It has a Linux adapter, on systemd, and a macOS adapter, on launchd, and both pass one contract suite.
- The install has the same seam: `deploy/install.sh` is the same on both, and `deploy/host/` holds a file for each.
  `deploy/door/` holds a file for each door, and `deploy/door/chosen` names the one it asks about.
- What Bumbo asks of a way to talk goes through the door port in `src/door/`.
  Each adapter gives its own limits, link forms and mention as `traits`, and `src/door/doors.ts` is the one place that chooses the adapter.
- `npm run check:ports` fails when `src/`, `bin/`, `scripts/`, either deploy script or `deploy/shared.sh`, which both read, names a system or a door outside its adapter and the place that chooses it.
  The check itself may name both, and `scripts/check-no-records.ts` the door, since it looks for a leaked token by its shape and says whose it is.
- One release serves every host.
  `deploy/pins.json` holds a sum for each build, and `node.version` and `node.sha256` keep meaning the Linux x64 one, since the updater of the release before reads them.

## Consequences

- Another host or door is an adapter, a file of the install and a line in the place that chooses; a second door also brings the setting that chooses between them.
- A change to the port has to hold on a system the builder may not have at hand.
- A Mac sleeps, and Bumbo with it.
- The sandboxed fetch and browser of later slices need an answer of their own on a Mac.
