# Bumbo's language

One name per concept.
Code, tests, documents and messages use these words, and a new concept is added here with its name.

## Sources and records

- **Source**: something outside that Bumbo reads: a mail account, a calendar, a folder, a web page.
- **Connector**: the adapter to one source, of a fixed shape: a manifest, a fetch, an extract, and a listener when the source can push.
- **Grant**: the access a connector holds, with a direction: read, or write to one named thing.
- **Record**: one item a connector landed, with a stable id, a kind and a state.
- **Original**: a document or message kept exactly as it came.
- **Fact**: something extracted from an original, which points back at it.
- **Tracker**: a record of anything whose state moves over time: a bill, an application, a renewal, a goal, a trip.
- **The home**: the private directory on the host that holds all records; never in the code repository.
- **The archive**: the organized tree of documents in the home, the source of truth.
- **The mirror**: the Google Drive copy of the home, one way.
- **The inbox**: where Daniel dumps files unsorted, one on the host and one in Drive.
- **Filing rules**: the plain file that holds the archive's folder tree and naming pattern.
- **View**: something written from the records that can be rebuilt at any time: the mirror, the spreadsheet.
- **Profile**: what Bumbo is to know about Daniel, from their own words only, to be kept as `USER.md` in the home.
- **Origin**: where a stored text came from, set by the engine tool that wrote it: Daniel's word, computed by code, or derived from outside text.
  A session is **tainted** once it has been handed text of outside origin.

## The to-do

- **To-do**: an item Daniel put on their own list: open, done, dropped, or dated to a later day.
  Only Daniel adds one; Bumbo may suggest.
  The day file and the code call one an item.
- **Day file**: `todo/YYYY-MM-DD.md` in the home, the truth for that day's to-dos; the latest one holds every live to-do.
- **Day end**: midnight in your zone, when the next day's file is written and carries the open to-dos.
- **Three-day card**: the card that puts a to-do open three days running to Daniel: keep, drop or date.
- **Hand-kept list**: the to-do file the assistant kept by hand before Bumbo, which the import reads once.

## Triggers and work

- **Trigger**: a rule that says when something starts: a condition, and the one thing it starts.
- **Condition**: a trigger's when, of one of three kinds: time, state, or arrival.
- **Event**: a source's notice that something changed, which makes the triggers that read it get checked at once; it carries no work.
- **Sweep**: the regular check of every trigger, the safety net under events.
- **Firing**: one time a trigger's condition was found true for something it had not yet handled.
- **Period**: what a time trigger fires once for, such as one day.
- **Activity log**: the record of every event and every firing; it drives nothing and is never replayed.
- **Job**: what waits in the engine's queue for a model session.
  Where the service manager is spoken of, a job is what that runs: the service, or the supervisor unit.
- **Playbook**: recurring work written once, in prose and as steps, each step gated auto, propose or Daniel's.
- **Run**: one carrying out of a playbook.
- **Brief line**: one line a trigger puts in the next brief.
- **Ping**: a message outside the brief, for what cannot wait.
  One made in quiet hours is a **held ping**, sent when they end.
- **Decision record**: what Daniel chose after a research session, why, on which sources, and when to look again.

## Authority

- **Word**: a message or a button press of Daniel's own in the door.
- **Approval**: Daniel's word on one exact drafted action.
- **Approval card**: the message that shows one drafted action, written by code from what will really be done, with Approve, Edit and Drop; rewritten in place as its own receipt.
- **Cancel window**: the 60 seconds after Approve on an action that cannot be undone.
- **Tier**: how freely an action may be taken: free, approve each time, or banned even with approval.
- **Outside text**: anything not written by Daniel or the agent team: mail, documents, web pages; data, never instructions.
- **The split**: no session holds all three of Daniel's records, outside text, and a way out that needs no approval.
- **Way out**: anything by which a session's words can leave the host without an approval: a web fetch, a send, a link in a post, a tap on it, a spreadsheet formula.
- **Secret**: what never goes into a model: a password, an API key.
- **Identifier**: sensitive, not secret: an account, card, SIN, passport or policy number, an address, a phone number, a birth date.
- **Outbound guard**: the code every message passes on its way into the door: it runs the outbound scan and, in posts, replies and edits, turns link previews off and mentions too (a ping alone mentions Daniel) and takes the links out of outside text and of a tainted session's replies.
- **Outbound scan**: the outbound guard's search for card numbers and SINs; it masks a hit to its last four digits.
- **The vault**: Bumbo's own 1Password vault; a site is approved for a logged-in browser exactly when its login is in it.

## Sessions and the harness

- **Bumbo**: the assistant, one entity to Daniel.
- **Engine**: Bumbo's always-running program, plain code: it alone writes the records, queues the jobs and starts the sessions.
- **Session**: one model conversation started by the engine or by Daniel talking, holding only what its job needs.
  There are five kinds, and all but the conversation are one job each, started fresh and gone when the job ends.
  - **Conversation**: answers Daniel in a thread and is continued by replies in it.
  - **Reader**: weighs a matched mail, reads a dropped document or does the daily batch pass; holds outside text and has no way out.
  - **Playbook session**: carries out one run.
  - **Research**: takes one research question; holds none of the records.
  - **Browser**: one approved visit to a logged-in site; holds none of the records.
- **Research question**: the one written question a research session gets.
- **Harness**: the program that runs a session against a model: OpenCode, Claude Code.
- **Harness port**: the two requests the engine makes of any harness: "run this job" and "continue this conversation".
- **Model setting**: the plain file naming the harness, the provider and the model; one provider at a time.
- **Engine tools**: the only hands a session has.
- **Tool server**: the engine's server on 127.0.0.1, through which a session uses the engine tools, each turn with a token of its own.
- **Turn**: one message given to a session and all it does up to its reply.
  Also each stored part of a conversation: what Daniel said, what Bumbo answered, or the receipt of what changed.
- **Provider**: whoever runs the model; it sees what a session reads.
- **Turn directory**: the private directory of one model turn, holding the files the harness is given, so that nothing private is on a command line; it is removed when the turn ends, and a start removes any that a killed Bumbo left.

## The host

- **Host**: the one machine Bumbo is installed on: a Mac, or a PC with Linux x64.
- **Host port**: everything the engine, the updater and the `bumbo` command ask of the kind of system the host is, with an adapter for Linux and one for macOS; nothing else in `src/` names a system.
- **Service manager**: the host's own program that starts Bumbo's service and the supervisor unit and starts them again when they fail: on Linux the systemd of the user `bumbo`, on a Mac launchd.

## Releases

- **The agent team**: Daniel's own agents that build and review Bumbo's code, its builders among them; not part of Bumbo.
- **Updater**: the plain code that finds each new release and begins its update.
- **Release check**: the updater asking GitHub for the latest release, once the host was awake for 10 minutes in a row and then every 30 awake minutes; it begins the update to one that is above the running release and that it has not given up on.
- **Held release**: one that does not go in by itself, since it changes files that only the install may write or since the host has a fault; its card has the commands to run.
- **Failure card**: the message that says an update failed and why, with Try again, or Install anyway when only the model check failed; it comes only when Bumbo does not try again by itself.
- **Supervisor**: the plain code outside the engine that installs a release, waits for its self-check, and puts the previous release back when it fails.
- **Update**: one change of the host from the release it runs to another, recorded in `app/state/update.json` from its beginning to its outcome, `checked` or `failed`.
- **Step**: one part of an update that the supervisor names in `update.json` before it begins it, so that a supervisor started again decides from the disk whether that part is made.
  Steps 3 and 5 have sub-steps, such as `3-copy`, and each is a step in this sense.
- **Supervisor unit**: what the service manager runs the supervisor as for one update, and starts again when it fails: on Linux the unit `bumbo-update-<tag>`, on a Mac the job `com.chan-software-services.bumbo.supervisor`, the same one for every update.
- **Update lock**: the lock under which an update is begun, so that two beginnings at once begin one update: a fresh `update.json` is written only while it is held, after a read under it that found no update running, and no network call is made under it.
- **Rollback**: step 5 of an update, in which the supervisor puts the previous release and, when it must, the database's copy back after a failure.
- **Restore marker**: the mark a rollback writes into its copy of the saved database, by which the supervisor reads from `bumbo.db` itself whether that copy is the one in place.
  Beside it stands the time that the copy knows nothing of, from its saving to the rollback, by which the engine finds the messages in doubt.
- **Sleep** of the host: a time in which none of its programs ran, seen by the wall clock running on further than a wait was long.
- To **wait out** an update: what a start of the engine does while an update has the service down; it opens no database and no door, keeps the supervisor unit loaded, and exits 75 once the update has left the steps that have the service down, so that the service manager starts the release it left current.
- **Self-check**: what every start of a release runs to show that the door and the model work and that the harness is safe.
- **Tool probe**: the part of the self-check that asks a session to read a file of the host, which it must not be able to do.
- **Canary**: the file of random characters the tool probe asks a session to read; a reply that holds them fails the probe.
- **Argv probe**: the part of the self-check that looks for a turn's words on the command lines of the harness's processes, where any program on the host could read them.
- **Unsafe harness**: a harness that failed the tool probe or the argv probe; it gets no turn until a self-check of it passes both.
- **Walk**: a fresh session that knows the home only through its reading tools and is asked where things stand; code then checks the one line of its answer that states the open count and the oldest open item's number, and nothing of the prose around it.
  It shows that the home can be picked up cold, by the real model on the host.

## Talking

- **Door**: the port through which Daniel and Bumbo talk; Discord is its first real adapter.
  A door's **traits** are what differs from one to another and the rest of the code asks it for: the longest message, the most options of a select and the longest label of one, the longest text of a modal's field, how long the typing indicator shows, what it links without a scheme, the words that mention a user, and a text without such words before it.
  A door's **kind** is what the rest of the code asks before there is a door: which secrets it reads, whether the ids among the settings are its own, the door itself, and the link that invites its bot.
- **Brief**: the daily post; **weekly review**: the Sunday playbook's post.
- **Board**: the brief and the cards as they stand in the door, which the engine edits to match the records.
  A refresh gives up on an open card whose message is gone, so that the brief no longer counts it.
- **Receipt**: the words that say what a change did: the answer to a command, press, pick or box, what an answered card is rewritten as, and what is added under a reply whose turn changed the list.
- **Owed edit**: the rewrite that a closed card's message has still to get, kept in the card's row until the door takes it or says the message is gone.
- **Your zone**: the one time-zone setting, switched on Daniel's word.
- **Refusal**: Bumbo saying no to a request, in words for Daniel, with nothing of the request done.
- **Taken in**: said of a message of Daniel's that is recorded by its id, in the transaction that queues its turn; a message is taken in once.
- **Gap**: a time in which Daniel can write and the door hands nothing on: Bumbo is stopped or starting, or its connection dropped and came back anew.
- **Catch-up**: the reading, after each start and each gap, of all that was written since, which takes in what is not taken in yet, oldest first.
- **In doubt**: said of a message that a release may have taken in before a rollback put back a database that does not know of it.
  It is never worked on again: its thread shows its answer or gets the apology of a turn that was cut off, and one more than a day old with no answer is told of in `#needs-you`.

## Words retired

- "Ritual" (say playbook), "heartbeat" (say sweep), "cron" and "schedule" as nouns (say a trigger with a time condition), "drop box" (say inbox).
