# 0005: Origin, taint and a closed list of ways out

Date: 2026-12-18

## Status

Accepted.

## Context

The split says that no session holds all of Daniel's records, outside text and a way out that needs no approval.
Watching only what one session reads is not enough: outside text stored in the home reaches the next session that reads it.
A way out is more than a fetch or a send, since Discord itself fetches a link it can preview, and a tap on a link sends whatever its URL holds.

## Decision

- Every stored text is to have an origin, set by what wrote it: Daniel's word, code, or outside.
- The engine will serve every tool a session has, over an MCP server on `127.0.0.1` with a token per turn.
  Each tool result will carry the origin of each text in it, and the engine will mark a session tainted the moment it hands it text of outside origin.
- A session has no way out.
  A closed list `WAYS_OUT` in `src/tools/ways-out.ts` will start empty; adding to it will be a reviewed change with a line in a decision record, and a test will hold that.
- The outbound guard applies to every message into the door: card and SIN numbers are masked to their last four digits, and in posts, replies and edits link previews are off and so are mentions, but for a ping to Daniel, and every link in outside text or in a tainted session's reply is rewritten so that it is neither fetched nor tappable.
  An answer to a command or a press is masked, and one too long for a message is cut when it is an `ack` and sent as several when it is a `followUp`.
  The door port's `ack` and `followUp` carry no settings for previews or mentions, so the Discord door is to turn both off on every answer.
- After a turn, code, not the model, will say what changed.

## Consequences

- A link in a tainted reply is plain text that Daniel cannot tap.
- A feature that needs a way out has to argue for it in a decision record.
- The first release stores no outside text, so a test with made-up outside text proves the rule.
- The scan catches slips, not attacks: the split is the barrier.
