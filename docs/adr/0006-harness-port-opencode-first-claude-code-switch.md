# 0006: A harness port, OpenCode first, Claude Code one switch away

Date: 2026-12-18

## Status

Accepted.

## Context

The harness, the program that runs a session against a model, may change, and a provider may refuse one.
Daniel chose OpenCode first, over a review's advice to start with Claude Code, and chose to have both adapters from the first release.

## Decision

- The engine talks to a harness through a port with two requests, `runJob` and `continueConversation`, whose errors are typed: unavailable, refused, timeout, bad output and expired.
  A fake passes its contract suite, and both adapters will pass the same one.
- OpenCode 2 is the default, and will be pinned to v2.6.3, fetched from the release's assets and checked by sha256.
- `/harness set claude-code` will switch to Claude Code, pinned exactly in `package.json`, with its own tools off and only Bumbo's MCP server.
- No message, replayed turn, instructions or token goes on a command line, which any local user can read.
  They will go on standard input, in the environment or in files of the turn directory.
- Under OpenCode's Claude Agent provider, OpenCode's permissions may not reach Claude Code's own tools.
  At v2.6.3 the provider's source turns those tools off itself; a newer version is pinned only after the same source is read again.
- Every self-check will run the tool probe and a probe of the harness's command lines, and a harness that fails one will have talking turned off.
- Neither harness updates itself: a new version is a Bumbo release.
- Tests will run OpenCode against a scripted stand-in model, and Claude Code against a stub program.

## Consequences

- Changing harness will be one command, and a conversation will go on, replayed from the engine's record.
- With a harness found unsafe, the list still works with the buttons, menus and slash commands.
- No agent-team session runs a real model turn for Bumbo, so the first one is on the host at the install.
