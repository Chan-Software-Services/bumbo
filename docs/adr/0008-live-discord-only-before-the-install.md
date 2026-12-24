# 0008: The real Discord is tested only before the install

Date: 2026-12-21

## Status

Accepted.

## Context

Some of Discord's behaviour shows only against Discord.
Daniel chose to let builders run the adapter as the real Bumbo bot in the real Bumbo server while Bumbo is being built, with no second test bot.
Once Bumbo is installed, a second process on its token would share the gateway with it, overwrite its slash commands and could answer Daniel's real messages.

## Decision

Before the install, builders will reach the real Discord in two runs and no others: the door's contract run (`npm run test:live-discord`) and the dev run (`node test/discord/dev-run.ts`).
Both will post made-up text only and delete the bot's own messages, threads and slash commands at their start and end.
A thread of the bot's that holds someone else's message will be left where it is and named.

The bot's token for these runs will be the token alone in `~/.config/bumbo-test/discord-token`, at mode 600 in a directory at mode 700.
It will be in no environment variable, command line, log, transcript or pull request, and Bumbo itself will never read the file.

`openLiveDoor()` in `test/discord/live.ts` will be the only code that reads it and the only way a test reaches the real Discord.
Before it connects it will check, by GET requests alone, and refuse at the first check that fails:

1. the file exists, is at mode 600 and is not empty;
2. Discord still takes the token;
3. the bot is in exactly one server, which holds Bumbo's four channels;
4. no installed Bumbo has ever posted its start line in `#activity`.

**Once Bumbo is installed, no builder, test or dev run connects to Discord as Bumbo, ever.**

Two independent things will enforce this.
The install will reset the token, so Discord itself will refuse the builders' copy (check 2).
Check 4 will refuse even when the reset was forgotten.

A fresh token for each build is no way round: an application has one bot token, so each reset would take the running Bumbo down.
The live token is no way round either, since a second process on it is the harm itself.

## Consequences

- After the install the door will be tested on the fake door and on made-up interaction payloads.
- The first meeting of a change with the real Discord is a release Daniel taps, with the self-check and the rollback behind it.
- A later piece of work that cannot do without a live run asks Daniel, in its own plan, for a second bot application with its own token.
