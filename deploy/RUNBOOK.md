# Runbook

Daniel's steps to install Bumbo on the home PC, and the commands to run it day to day.
Every command here is run on the home PC, by a user who may use `sudo`.
Bumbo's own command is always named by its full path, `/home/bumbo/.local/bin/bumbo`, so no shell profile matters.

## The install

Run these steps in order.
The install script changes nothing that is already right, so any step that stops can be run again.
It stops at step 2, leaving the release that runs as it is, while an update has not ended, and when run from a tag older than that release.

### 1. Clone the release tag

Clone the release, which checks out its tag:

```sh
git clone --branch v0.1.0 --depth 1 https://github.com/Chan-Software-Services/bumbo.git
cd bumbo
```

Check that HEAD is the tag, which the install asks for:

```sh
git describe --tags --exact-match
```

It prints `v0.1.0`.

### 2. Copy the list file to the home PC

The assistant hands over the to-do list it kept by hand, as one file.
Copy it to the home PC with the command the coordinator's walkthrough gives, since this repository names no host.
The steps below take it to be at `~/today.md`.

### 3. Reset the bot token

Open https://discord.com/developers/applications, the Bumbo application, Bot, and press Reset Token.
Confirm with your two-factor code and copy the new token.
Paste it into the install's prompt in step 4 and nowhere else: not in Discord, not to an agent, not in a file.
Never paste the build's token there: the reset has just voided that one, which is wanted.

Have your Discord user id at hand too.
In Discord, turn on Settings, Advanced, Developer Mode, then right-click your own name and choose Copy User ID.

### 4. Run the install

From the clone:

```sh
sudo ./deploy/install.sh --import ~/today.md
```

It prints one line per step, seven in all, each ending in `done`, or in `already done` when it changed nothing.
At step 3 it asks three things.
`Bot token (press Reset Token in the Discord developer portal first and paste the new one here only):` takes the token from step 3 above, and does not show it.
`Daniel's Discord user id (digits only):` takes your user id.
`Zone (default Asia/Taipei):` takes a zone name, or Enter for the default.

### 5. Log in to Claude

At its step 5 the install runs the Claude login as the user `bumbo`.
Follow what it prints: open its link in a browser, sign in, and paste the code it gives back into the terminal.
When the login ends without an error but Claude is still not logged in, the install says `The Claude login did not finish: run the install again.`
When the login itself fails, the install stops there.
Either way the command of step 4 is the rerun.

### 6. Let the install finish

Step 6 imports the list file.
Step 7 enables `bumbo.service`, runs `bumbo doctor`, starts the service and waits up to 8 minutes for the self-check, which it prints.
A self-check that passed holds `"door": true`, `"model": true` and `"probe": "pass"`.
The last line reads `7. bumbo.service enabled and started, and its self-check: done`.
The bot is already in the Bumbo server; were it in none, the install would print a link to invite it with, and go on once it is in.

In Discord, `#activity` now holds `Bumbo v0.1.0 (<commit>) started · harness opencode · model <model>` and `Self-check passed.`.
Tell the coordinator that the install is done: they check that the build's token no longer works.

### 7. Run the walk

In the Bumbo server, run the slash command:

```
/bumbo walk
```

The answer is shown to you alone.
It ends with `Walk passed: the answer names the open count (<n>) and the oldest open item's number (<m>).`, which `#activity` holds too.
The walk asks for one line of the answer to read `Open: <n>. Oldest: #<m>.`, or `Open: 0. Oldest: none.` when nothing is open.
The code checks that line and reads nothing else of the answer, so a passed walk says nothing about the words around it.
A line that starts with `Walk failed:` says whether the answer's line is missing, stands more than once or holds a wrong number.
Read the answer above that line and run the walk once more, since a model words an answer differently each time.
A line that starts with `Walk not run:` says why, and `Walk: the model turn failed (<kind>).` says that the harness gave no answer.
On either of those, or on a second `Walk failed:`, run `/bumbo status` and "Check the host" below, then switch the harness as "When talking stops" below says and run the walk again.

### 8. Read the first brief

The brief is posted in `#brief` at 08:00 in your zone, each day.
When the install ends after 08:00, the first one comes within a minute of the start, and one sent after noon holds a second line, `(late: Bumbo was down at 08:00)`.
It reads like this, with your own items:

```
**Fri 25 Dec** · Asia/Taipei
**To-do** (3 open)
1. Water the fern · since Fri 25 Dec
2. Return the library books · since Fri 25 Dec
3. Oil the gate · since Fri 25 Dec
```

Items put away until a day are named on a line that starts with `**Dated**:`.
When a card waits for you, a last line reads `**Needs you**: 1 card in #needs-you`.
Under the text are two menus, "Mark done…" and "Drop…", and two buttons, "Add" and "Date…".
The brief has a thread, named for the day.
`#activity` says `Posted the brief for <day>.`.

## Day to day

### Check the host

```sh
sudo -iu bumbo /home/bumbo/.local/bin/bumbo doctor
```

It prints one line per check, `ok` or `FAIL`, and exits non-zero when any check failed.

### Read the journal

Bumbo's log is the journal of the user `bumbo`.
Reading it by that user's id needs no user bus:

```sh
sudo journalctl _UID=$(id -u bumbo)
```

To follow it as it is written:

```sh
sudo journalctl _UID=$(id -u bumbo) --follow
```

To read today's alone:

```sh
sudo journalctl _UID=$(id -u bumbo) --since today
```

### Update

A new release comes as a card in `#needs-you`: `Release <tag> is ready (commit <commit>).`, with the buttons "Update" and "Not now".
Press Update, and the card ends as `Updated to <tag>.`, or as `Update to <tag> failed: <reason>. Still on <the old tag>.`.
A release that fails its self-check is rolled back by itself.

When the bot is down, or for a release you declined, update from the terminal:

```sh
sudo -iu bumbo /home/bumbo/.local/bin/bumbo update <tag>
```

It looks every 5 seconds and prints the step it finds when that has changed, and exits 0 when the new release passed its self-check and 1 when the update failed.
While another update runs, it follows that one for the same tag and refuses another tag.

An update changes the release alone: it never writes the installed `bumbo.service`, and `bumbo doctor` does not compare it with the release's.
After an update to a release that changes `deploy/bumbo.service`, run `sudo ./deploy/install.sh` from a fresh clone of that release's tag, in a new directory, and then restart Bumbo as "Restart, stop and start" below says.

### When talking stops

When Bumbo stops answering in `#chat`, or `#needs-you` marks the harness unsafe with a line that ends `so talking is off.`, switch the harness in the Bumbo server:

```
/harness set claude-code
```

It switches, runs the self-check on the new harness and says whether it passed.
`/bumbo status` shows where Bumbo stands at any time.

Both harnesses use the Claude login of the user `bumbo`, so switching does not help when that login has ended.
This says whether it has:

```sh
sudo -iu bumbo env DISABLE_AUTOUPDATER=1 /home/bumbo/app/current/node_modules/.bin/claude auth status
```

Log in again with this, without running the install, and then restart Bumbo as "Restart, stop and start" below says:

```sh
sudo -iu bumbo env DISABLE_AUTOUPDATER=1 /home/bumbo/app/current/node_modules/.bin/claude auth login
```

### Restart, stop and start

Under `sudo` there is no user bus, so `bumbo`'s systemd is reached as a machine:

```sh
sudo systemctl --user -M bumbo@ restart bumbo.service
sudo systemctl --user -M bumbo@ stop bumbo.service
sudo systemctl --user -M bumbo@ start bumbo.service
sudo systemctl --user -M bumbo@ status bumbo.service
```

`bumbo todo import` refuses while the service runs, and says to stop it first.

### Change the bot token

Reset the token as in step 3 of the install, then write it over the old one, as the user `bumbo`:

```sh
sudoedit -u bumbo /home/bumbo/.config/bumbo/secrets.env
```

The file holds one line, `DISCORD_TOKEN=<token>`.
Then restart Bumbo:

```sh
sudo systemctl --user -M bumbo@ restart bumbo.service
```
