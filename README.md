# Bumbo

Bumbo is to be Daniel's personal assistant, one always-on service on their own machine that they talk to in Discord; the `bumbo` command that runs it is built, and its install on the host is not yet.
Its first work is Daniel's daily to-do: every morning it posts the day's list, built by code with no model, and Daniel changes it with menus, buttons or slash commands.
It is to run as its own operating system user, so that no other work on the machine can read its records.

The words it is described in are in [`CONTEXT.md`](CONTEXT.md), and the decisions behind it are in [`docs/adr/`](docs/adr/README.md).

## This repository holds no records

The repository is public and holds code and documents only.
Daniel's records and the tokens live on the host, outside any checkout.
Test data is made up.
`npm run check:no-records` refuses a tracked file outside the allowed paths, a day file outside `test/fixtures/`, a database or `.env` file, a Discord bot token shape and a private key header.
To have it also refuse a list of known strings, set `BUMBO_MARKERS_FILE` to a JSON file of the form `{"markers": ["..."]}`.

## Running the checks

Use the Node version in `.nvmrc` (`nvm install` reads it).

```sh
npm ci
npm run check
```

`check` runs the typecheck (`npm run typecheck`), Biome (`npm run lint`), the no-records check (`npm run check:no-records`) and the tests (`npm test`).
CI runs the same on every push and pull request.
The tests download the OpenCode release pinned in [`deploy/pins.json`](deploy/pins.json) into `~/.cache/bumbo/` when it is not there yet, or when the binary there is no longer the one that was unpacked.

`npm run test:live-discord` is not part of `check`: it is for the real Discord, which is reached only before the install ([ADR 0008](docs/adr/0008-live-discord-only-before-the-install.md)), and when it may not run it fails with a line saying why.

## Installing and running

`bin/bumbo` is the command: `bumbo run` is the service, `bumbo todo import <file>` fills an empty list from one kept by hand, and `bumbo invite-url` prints the link that invites the bot to a server.
It runs the release it is in with the Node installed beside the releases on the host, never the system's, and reads everything under the home directory of the user who runs it: the home in `~/home`, the bot token as `DISCORD_TOKEN` in `~/.config/bumbo/secrets.env`, and its state in `~/app/state`.
A checkout has no such Node beside it, so it names its own in `BUMBO_NODE`.

The steps to install Bumbo and run it belong in `deploy/RUNBOOK.md`, which is not written yet.
