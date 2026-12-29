# Messages are taken in once, and what was missed is caught up

Date: 2026-12-29

## Status

Accepted.

## Context

The door hands on only what is written while it is connected, and an update stops Bumbo for minutes.
What Daniel wrote in between was never answered, and nothing told them so.
A message can also come twice, live and in a list of what was written, and a turn may change the to-do list, so handling it twice does harm.
A rollback puts back the database saved before the update (0003), which does not know what the failed release took in.

## Decision

- A message is recorded, by its id, in the transaction that queues its turn.
  One that has a record is not taken in again.
- After each start, and after a gap in the connection, the engine asks the door for all that was written since, and takes in what has no record, oldest first, before anything written later.
  When the door still cannot list it after a few tries, or cannot open its thread, it is tried again each minute, and what is written later no longer waits for it.
- The first start of a release that does this begins from that start, and catches up on nothing older.
- What is more than a day old by then gets no turn: Daniel is told once how many such messages there are, with a link to the first.
- A rollback writes into its copy of the database, beside the restore marker, the window in which that copy knows nothing of what was done.
  For a message of that window the door's own history says whether the failed release answered it.
  One that it did not answer gets no turn, but the apology of a turn cut off by a crash, or the day-old notice when it is that old.
- There is no second database for what a rollback must not forget: 0003 stands.

## Consequences

- No message is worked on twice, and no change to the list is made twice.
- Daniel may be asked to write a message again that a failed release had read and done nothing about.
- A door has to be able to list what was written since a time, in its channels and their threads, but for private threads that are archived, and to say when it was away.
- Buttons, menus and commands that are pressed while Bumbo is stopped are lost: a door does not list them.
