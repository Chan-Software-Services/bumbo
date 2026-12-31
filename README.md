# Bumbo

Bumbo is Daniel's personal assistant, one always-on service on their own machine that they talk to in Discord.
Its first work is Daniel's daily to-do: every morning it posts the day's list, built by code with no model, and Daniel changes it with menus, buttons or slash commands, or by talking to it in `#chat`.
What Daniel writes while it is stopped is answered once it is up again, unless it is more than a day old by then.
It runs on a Mac or on Linux x64, as its own operating system user, so that no other work on the machine can read its records.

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

`check` runs the typecheck (`npm run typecheck`), Biome (`npm run lint`), the no-records check (`npm run check:no-records`), the check on names (`npm run check:ports`) and the tests (`npm test`).
`check:ports` refuses the name of a system, such as `systemd` or `launchctl`, and the name of a door, `discord`, in `src/`, `bin/`, `scripts/`, either deploy script or `deploy/shared.sh`, outside the adapters and the few files it lists, in a comment too ([ADR 0010](docs/adr/0010-host-and-door-are-ports.md)).
What is one system's own belongs in its adapter under `src/host/`, or in its file of `deploy/host/`, and what is one door's own in its adapter under `src/door/`, or in its file of `deploy/door/`.
A second door would be an adapter in a directory of its own beside `src/door/discord/`, a line in [`src/door/doors.ts`](src/door/doors.ts), a file beside [`deploy/door/discord.sh`](deploy/door/discord.sh) for the install and the removal, and its name and its directory in [`scripts/check-ports.ts`](scripts/check-ports.ts).
It would also bring the setting that chooses between the doors: today the choice is `CHOSEN` in `src/door/doors.ts` and the same word in `deploy/door/chosen`.
CI runs the same, with `shellcheck deploy/*.sh deploy/host/*.sh deploy/door/*.sh test/macos/*.sh` before it, and in a second job it runs the install itself on the runner, as `sudo ./deploy/install.sh --ci`, and then the removal, and both once more with the records deleted.
In a third job it runs [`test/macos/run.sh`](test/macos/run.sh): the install, the service, its updates and the removal of a Mac, in a Linux container whose programs answer as Apple's manual pages say, since no job runs on macOS.
It needs only Docker, so it runs the same way on your machine, and says what the manuals say, not what a Mac does.
CI runs once when a pull request is opened and once for each push to its branch, unless it conflicts with its base, and for each push to `dev` or of a `v*` tag; any other push gets no run.
The tests download the OpenCode release pinned in [`deploy/pins.json`](deploy/pins.json) into `~/.cache/bumbo/` when it is not there yet, or when the binary there is no longer the one that was unpacked.

`npm run test:live-discord` is not part of `check`: it is for the real Discord, which is reached only before the install ([ADR 0008](docs/adr/0008-live-discord-only-before-the-install.md)), and when it may not run it fails with a line saying why.
So is `node test/discord/dev-run.ts`, the dev run: a whole Bumbo on a temporary home with a made-up list and a scripted model, whose posts go to the real Discord, are printed, and are deleted when it ends.
`npm test` runs that same script on the fake door.

## Installing and running

Bumbo installs on a Mac or on Linux x64, for a user `bumbo` of its own whose home is `/Users/bumbo` on a Mac and `/home/bumbo` on Linux, written `~bumbo` below.

`sudo ./deploy/install.sh`, from a checkout whose HEAD is a release tag, installs that release for the user `bumbo`, which it creates: the Node and the OpenCode pinned in [`deploy/pins.json`](deploy/pins.json), the release under `~bumbo/app/releases/`, the home, the bot token it asks for, the Claude login, and the service, which it enables and starts.
The service is a launchd daemon on a Mac, and the `bumbo.service` unit of that user's own systemd on Linux ([ADR 0011](docs/adr/0011-own-os-user-and-home-on-either-host.md)).
`--import <file>` also fills the empty list from one kept by hand.
`--home <archive>` fills a host that has no home yet with the one that `uninstall.sh --save-home` saved on another, as a move does; not with `--import`.
A rerun changes nothing that is already right, and says "already done" for each step it finds so.
It ends with a failure, and a line saying why, when the installed Bumbo's self-check does not pass.
On a Mac it needs macOS 13.5 or later and the Command Line Tools, and on Linux systemd, `curl`, `git` and `sudo`.
`--check` only makes the checks of the host that the install begins with, and says what each found.

`sudo ./deploy/uninstall.sh` takes all of that out again, after an install that stopped at any step too.
With a home there it needs `--save-home <file>`, which saves the records in an archive first, or `--delete-home`, and changes nothing without one of them.
It lists what it will delete and goes on only on the word `remove`; `--yes` leaves out the list and the question.

`bin/bumbo` is the command, installed as `~bumbo/.local/bin/bumbo`: `bumbo run` is the service, `bumbo service <start|stop|restart|status>` starts, stops or restarts it, or says whether it runs, `bumbo todo import <file>` fills an empty list from one kept by hand, `bumbo invite-url` prints the link that invites the bot to a server, `bumbo doctor` checks that the host is as the install leaves it, `bumbo update <tag>` updates Bumbo to the release `<tag>` and, looking every 5 seconds, says the step it finds when that has changed, until the update is checked or has failed, and `bumbo supervise [<tag>]` makes the update that `app/state/update.json` records, to `<tag>` if one is given, which the supervisor unit runs and nobody runs by hand.
While an update runs, `bumbo update` for its tag follows it and for another tag refuses, as does `bumbo todo import`.
`bumbo update` also refuses a newer release that needs the install.
A running Bumbo also asks GitHub for the latest release of the repository its settings name, every 30 minutes that the host is awake, and installs a newer one by itself, as `bumbo update` does.
`#activity` says so, and `#needs-you` has a card only when the update failed, when the release needs the install, or when no update can be made on the host.
So publishing a release installs it.
`bumbo run` started while an update has the service down opens no database and connects to no Discord: it waits, and exits 75 once the update has left the steps that have the service down, so that the service manager starts the release it left current.
A pushed `v*` tag becomes that GitHub release through [`.github/workflows/release.yml`](.github/workflows/release.yml).
`bin/bumbo` runs the release it is in with the Node installed beside the releases on the host, never the system's, and reads everything under the home directory of the user who runs it: the home in `~/home`, the bot token as `DISCORD_TOKEN` in `~/.config/bumbo/secrets.env`, and its state in `~/app/state`.
A checkout has no such Node beside it, so it names its own in `BUMBO_NODE`.

Daniel's steps for the install, in order and each with its command, and those to run Bumbo day to day are in [`deploy/RUNBOOK.md`](deploy/RUNBOOK.md).
