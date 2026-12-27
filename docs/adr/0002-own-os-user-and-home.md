# 0002: Bumbo has its own OS user and home

Date: 2026-12-18

## Status

Replaced by 0011.

## Context

The host also runs the agent team, whose sessions run code from repositories, install packages and read web pages all day.
Under one login, every one of them could read Bumbo's records and tokens.
The agent team and Bumbo also need versions of OpenCode that do not sit well side by side.

## Decision

Bumbo will run as the OS user `bumbo`, with home `/home/bumbo` at mode 700, shell `/bin/bash` and linger on, so that its systemd user services run with no login.

| Path under `/home/bumbo`      | What it will hold                                                                                                |
| ----------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| `app/releases/<tag>/`         | one release: the source tree at that tag, its `node_modules` and the pinned OpenCode under `vendor/opencode/`    |
| `app/runtime/`                | the pinned Node                                                                                                  |
| `app/current`, `app/previous` | symlinks to releases                                                                                             |
| `app/state/`                  | what the supervisor and a starting release share, a database copy before an update, and the per-turn directories |
| `home/`                       | the home: the records, a git repository with no remote, committed by the engine after every write                |
| `.config/bumbo/secrets.env`   | the Discord token, at mode 600, outside the home so that a copy of the home never carries it                     |

The host's disk will not be encrypted for Bumbo, by Daniel's word.

## Consequences

- No agent-team session will be able to read the records or the tokens.
- Whoever has root on the host, or the disk itself, will be able to read them.
- Installing will be a step Daniel runs with `sudo`, and the service will be managed from another account with `systemctl --user -M bumbo@`.
- Bumbo will have its own model login and its own harness installs.
