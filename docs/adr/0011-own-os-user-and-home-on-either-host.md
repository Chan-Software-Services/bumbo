# 0011: Bumbo has its own OS user and home, on either host

Date: 2026-12-27

## Status

Accepted.
It replaces 0002.

## Context

The reasons of 0002 stand: the host also runs the agent team, whose sessions run code from repositories, and under one login every one of them could read Bumbo's records and tokens.
0002 named Linux's paths and systemd alone, and Bumbo now runs on a Mac too.

## Decision

Bumbo runs as the OS user `bumbo`, with shell `/bin/bash` and a home at mode 700, `/home/bumbo` on Linux and `/Users/bumbo` on a Mac.
Nobody logs in as it, and its service runs all the same.

| Path under the user's home    | What it holds                                                                                                    |
| ----------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| `app/releases/<tag>/`         | one release: the source tree at that tag, its `node_modules` and the pinned OpenCode under `vendor/opencode/`    |
| `app/runtime/`                | the pinned Node                                                                                                  |
| `app/current`, `app/previous` | symlinks to releases                                                                                             |
| `app/supervisor`              | on a Mac, a symlink to the release whose supervisor makes the update                                             |
| `app/state/`                  | what the supervisor and a starting release share, a database copy before an update, and the per-turn directories |
| `home/`                       | the home: the records, a git repository with no remote, committed by the engine after every write                |
| `.config/bumbo/secrets.env`   | the Discord token, at mode 600, outside the home so that a copy of the home never carries it                     |

- On Linux the service is a unit of that user's own systemd, with linger on.
- On a Mac it is a launchd daemon that runs as that user.
  Loading and unloading one needs root, so the user may run five exact `launchctl` commands through `sudo`, which start and stop Bumbo's own two jobs and nothing else.
  The files those jobs are read from are root's.
- On a Mac the user has no password and no keychain, and is hidden from the login window.

Bumbo does not ask for the host's disk to be encrypted, by Daniel's word.

## Consequences

- No agent-team session can read the records or the tokens.
- Whoever has root on the host can read them, and so can whoever has a disk that is not encrypted.
- Installing is a step Daniel runs with `sudo`, and `bumbo service` manages the service from then on.
- Bumbo has its own model login and its own harness installs.
- On a Mac with FileVault on, Bumbo starts after a restart only once someone has unlocked the disk.
