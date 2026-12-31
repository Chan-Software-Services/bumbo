# Runbook

Daniel's steps to install Bumbo on a Mac or on Linux, and the commands to run it day to day.
Every command here is run in a terminal of the machine that Bumbo is on, by a user who may use `sudo`.
Where the two systems differ, each command is given under "On a Mac" and "On Linux".
Bumbo's own command is always named by its full path, so no shell profile matters.

A word in angle brackets is yours to fill in.
`<tag>` is the release's tag, which https://github.com/Chan-Software-Services/bumbo/releases names.

On a Mac that has no Bumbo yet, follow "The first run on a Mac" alone, which leads through "The install" and shows what to expect.

## The first run on a Mac

It needs macOS 13.5 or later, and an account that may use `sudo`, which is an administrator's.

Each step has what Daniel should see; when they see anything else they stop there, but for a question for their Mac password, which `sudo` may ask at any step, and send the team the step's number and the last 20 lines that the install, the removal or `bumbo` printed.
Those programs print no token; a code pasted at step 5, and all that `claude setup-token` prints, are secrets that are never sent, and Terminal is cleared (Command-K) right after either.

1. Get ready: in Terminal, `xcode-select -p` prints a path; if not, run `xcode-select --install` and finish its window.
   Have a newly reset bot token and your Discord user id at hand, as the runbook's "Reset the bot token" says.
2. Clone the release: `git clone --branch <tag> --depth 1 https://github.com/Chan-Software-Services/bumbo.git`, then `cd bumbo`.
3. Check the Mac: `sudo ./deploy/install.sh --check`.
   You see one line per check, each starting with `ok`, and at the end `This host is ready. Nothing was changed.`
   One line may start with `warn`, the one on Apple's time server: go on, and send the team that line.
4. Install: `sudo ./deploy/install.sh`, with `--import <file>` when you have a list to bring.
   When macOS asks whether Terminal may administer the computer, allow it.
   You see `1. The user bumbo, its home at 700 and its sudo rule: done`, and `2.` within some minutes.
   Then it asks for the bot token, your user id and your zone, and prints `3.` and `4.`, each `done`.
5. Log in to Claude when step 5 prints a link: open it in your own browser, sign in, and paste the code back.
   You see `5. The Claude login: done`.
6. Let it finish: macOS may show a notice about a background item, which you leave on.
   You see `6. The to-do import: skipped without --import`, or `done` with a list.
   Then you see the lines of `bumbo doctor`, each starting with `ok`, then the self-check with `"door": true`, `"model": true` and `"probe": "pass"`, then `ok    An update may stop and start Bumbo`, then a line that starts with `7.` and ends in `done`.
   When the bot is in no server yet, a link comes first: open it, choose your server, and the script goes on.
   In Discord, `#activity` says that Bumbo started and `Self-check passed.`
7. Look at it: `sudo -iu bumbo /Users/bumbo/.local/bin/bumbo doctor`.
   You see only lines that start with `ok`.
8. Stop and start it, with `sudo -iu bumbo /Users/bumbo/.local/bin/bumbo service stop`, then `status` after a minute, then `start`.
   You see `Bumbo is stopped.` both times, then `Bumbo is started.`, and a new start line in `#activity`.
9. Run `sudo ./deploy/install.sh` once more, without `--import`.
   You see the seven numbered lines, each ending in `already done` or `skipped without --import`, with the doctor's lines, the self-check and the line on updates before the seventh, and it asks for nothing of Bumbo's.
10. Close the lid for five minutes, open it, wait two minutes, and send `/bumbo status` in Discord.
    You see an answer; while the lid was closed there was none.
11. Restart the Mac and log in as yourself, and do nothing else.
    You see a new start line in `#activity` within two minutes.
12. To undo it all, at any step: `sudo ./deploy/uninstall.sh --delete-home`, or `--save-home ~/bumbo-home.tar.gz` to keep the records.
    You see a list of what it will delete and a question: type `remove` and press Enter.
    Then you see one numbered line per part, what is left for you to delete by hand, and last `Bumbo is off this host.`

An update is the one thing left, and the next release is its walk; a rollback on a Mac shows itself only when a release fails there.

### When a step shows something else

Send the team the step's number and its lines all the same.
This is the way on, where there is one:

| Step    | What you see                                                               | The way on                                                                                                                            |
| ------- | -------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| 3       | The check stops at launchd                                                 | Nothing was changed; wait for a fix.                                                                                                  |
| 3       | The line on Apple's time server starts with `warn`                         | Go on; each start of Bumbo waits up to 10 minutes before its first look at what is due.                                               |
| 3 to 6  | A line that starts with `Stopped at step`                                  | It names the command that failed; the install can be run again, and takes up where it stopped.                                        |
| 4 or 12 | macOS does not let Terminal make or delete the user                        | Allow Terminal under System Settings, Privacy & Security, Full Disk Access, and run the same command again.                           |
| 4 or 6  | The user is made, and a command run as `bumbo` or the start of Bumbo fails | `sudo ./deploy/uninstall.sh --delete-home`, and wait for a fix.                                                                       |
| 5 or 6  | The login does not finish, or Bumbo does not keep it                       | "The Claude login on a Mac does not hold" below.                                                                                      |
| 6       | launchd did not take the job                                               | Turn Bumbo's switch on under System Settings, General, Login Items & Extensions, and run `sudo ./deploy/install.sh` again.            |
| 6       | An update could not stop and start Bumbo                                   | No release goes in by itself; send the team the lines, and a new release comes by `sudo ./deploy/install.sh` from a clone of its tag. |
| 7 or 8  | `bumbo doctor` or `bumbo service` fails, as when `sudo` refuses            | "Start and stop it by hand" below.                                                                                                    |
| 10      | No answer once the Mac is awake                                            | `sudo -iu bumbo /Users/bumbo/.local/bin/bumbo service restart`                                                                        |
| 11      | No start line                                                              | `sudo -iu bumbo /Users/bumbo/.local/bin/bumbo service start`, and wait for a fix.                                                     |
| 12      | A part is `not removed`                                                    | Run the same command again: it takes up what is left.                                                                                 |
| later   | An update fails, does not end, or is rolled back                           | "When an update fails" and "An update that does not end" below.                                                                       |

### What this first run is the first to show

Nothing before it has run on a Mac, so each of these is shown by it alone, or not even by it:

- That the pinned Mac builds of Node, Claude Code and OpenCode run: steps 6 and 7 show it.
- That an update may stop Bumbo hard, by `launchctl kill`, and that Bumbo then ends at its next start what a killed one left: only an update or a crash shows it.
- That `caffeinate` keeps an idle Mac awake during an update: the first update shows it.
- That a home moves to or from a real Mac: the first move shows it.

An Intel Mac goes through the same steps; its two builds are pinned and have run nowhere in the team.

## The install

Run these steps in order.
The install script changes nothing that is already right, so any step that stops can be run again.
It stops at step 2, leaving the release that runs as it is, while an update has not ended, and when run from a tag older than that release.

### 1. Clone the release tag

Clone the release, which checks out its tag:

```sh
git clone --branch <tag> --depth 1 https://github.com/Chan-Software-Services/bumbo.git
cd bumbo
```

Check that HEAD is the tag, which the install asks for:

```sh
git describe --tags --exact-match
```

It prints `<tag>`.

### 2. Bring a to-do list

This step is only for a to-do list kept by hand until now, as one file.
Copy it to this machine.
The steps below take it to be at `~/today.md`.

### 3. Reset the bot token

Open https://discord.com/developers/applications, the Bumbo application, Bot, and press Reset Token.
Confirm with your two-factor code and copy the new token.
Paste it into the install's prompt in step 4 and nowhere else: not in Discord, not to an agent, not in a file.
The reset has voided every older token, so a Bumbo that still runs with one is locked out.

Have your Discord user id at hand too.
In Discord, turn on Settings, Advanced, Developer Mode, then right-click your own name and choose Copy User ID.

### 4. Run the install

From the clone, see first whether this machine has what the install needs, which changes nothing:

```sh
sudo ./deploy/install.sh --check
```

Then install:

```sh
sudo ./deploy/install.sh
```

With a list to bring, this instead:

```sh
sudo ./deploy/install.sh --import ~/today.md
```

It prints one line per step, seven in all, each ending in `done`, or in `already done` when it changed nothing.
At step 3 it asks three things.
`Bot token (press Reset Token in the Discord developer portal first and paste the new one here only):` takes the token from step 3 above, and does not show it.
`Daniel's Discord user id (digits only):` takes your user id.
`Zone (default Asia/Taipei):` takes a zone name, or Enter for the default.

On a Mac, the seven lines of a first install are these:

- `1. The user bumbo, its home at 700 and its sudo rule: done`
- `2. Node <version> and the release <tag>: done`
- `3. The bot token, Daniel's user id and the zone: done`
- `4. The home, OpenCode's config, the launchd jobs and their logs: done`
- `5. The Claude login: done`
- `6. The to-do import: skipped without --import`, or `done` with a list
- `7. Bumbo enabled and started, and its self-check: done`

On Linux, three of them differ:

- `1. The user bumbo, its home at 700 and linger: done`
- `4. The home, OpenCode's config and bumbo.service: done`
- `7. bumbo.service enabled and started, and its self-check: done`

### 5. Log in to Claude

At its step 5 the install runs the Claude login as the user `bumbo`.
Follow what it prints: open its link in a browser, sign in, and paste the code it gives back into the terminal.
The code is a secret: clear the terminal right after, on a Mac with Command-K.
When the login ends without an error but Claude is still not logged in, the install says `The Claude login did not finish: run the install again.`
When the login itself fails, the install stops there.
Either way the command of step 4 is the rerun.
On a Mac where the login fails again and again, see "The Claude login on a Mac does not hold" below.

### 6. Let the install finish

Step 6 imports the list file, when there is one.
Step 7 has the system start Bumbo whenever the machine starts, runs `bumbo doctor`, starts Bumbo and waits up to 8 minutes for the self-check, which it prints.
A self-check that passed holds `"door": true`, `"model": true` and `"probe": "pass"`.
When the bot is in no server yet, the install prints a link to invite it with, and goes on once it is in.

On a Mac, step 7 also tries whether an update may stop and start Bumbo.
macOS may show a notice about a background item, which you leave on.
Bumbo's switch is under System Settings, General, Login Items & Extensions; with it off, Bumbo does not start.

In Discord, `#activity` now holds `Bumbo <tag> (<commit>) started · harness opencode · model <model>` and `Self-check passed.`.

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
When Bumbo knows what to do about that failure, the line says it in plain words after the kind.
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

On a Mac:

```sh
sudo -iu bumbo /Users/bumbo/.local/bin/bumbo doctor
```

On Linux:

```sh
sudo -iu bumbo /home/bumbo/.local/bin/bumbo doctor
```

It prints one line per check, `ok` or `FAIL`, and exits non-zero when any check failed.
On a Mac, a check that fails on the `sudo` rule, as it may after an upgrade of macOS, is mended by running `sudo ./deploy/install.sh` again from the clone of the release that runs.

### Read the log

On a Mac, Bumbo's log is a file that only `bumbo` and root may read, and each of its lines starts with its time in UTC.
To read the end of it:

```sh
sudo tail -n 50 /Library/Logs/Bumbo/service.log
```

To follow it as it is written:

```sh
sudo tail -n 50 -f /Library/Logs/Bumbo/service.log
```

To read the lines of today alone, by the date in UTC:

```sh
sudo grep "^$(date -u +%Y-%m-%d)" /Library/Logs/Bumbo/service.log
```

An update has a log of its own:

```sh
sudo tail -n 50 /Library/Logs/Bumbo/supervisor.log
```

On Linux, Bumbo's log is the journal of the user `bumbo`, an update's too.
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

Bumbo installs each new release by itself, and there is nothing to do.
It looks for one once the machine has been awake for ten minutes, and then every 30 minutes that it is awake.
`#activity` says `Updating from <the old tag> to <tag>.`, and some minutes later `Updated from <the old tag> to <tag>.` with a link to what changed.
A message that Bumbo had received but not answered when it stopped for the switch is answered afterwards.
What you write while it is stopped is answered too, oldest first, once Bumbo is up again.
What was written more than a day before Bumbo came up is not answered: one message in `#needs-you` says how many such messages there are, and links the first.
Publishing a release is all it takes, so a release that is not to be installed is not published.

Some releases do not go in by themselves, and a card in `#needs-you` says so and why.
A release may change files that only the install may write, or Bumbo may not be able to stop and start itself on this machine.
The card has the three commands to run, and the old release runs until you have run them, or until Bumbo finds that nothing holds the new one any more.
The card closes itself afterwards.

When the bot is down, update from the terminal.
On a Mac:

```sh
sudo -iu bumbo /Users/bumbo/.local/bin/bumbo update <tag>
```

On Linux:

```sh
sudo -iu bumbo /home/bumbo/.local/bin/bumbo update <tag>
```

It looks every 5 seconds and prints the step it finds when that has changed, and exits 0 when the new release passed its self-check and 1 when the update failed.
While another update runs, it follows that one for the same tag and refuses another tag.
It refuses a newer release that needs the install.

To go back to an older release, run the same command with its tag.
It leaves the files that only the install writes as they are, and Bumbo does not install the release you left again by itself.

### When an update fails

A card in `#needs-you` says that the update failed and why, and which release runs, which is mostly the old one.
It comes once, and Bumbo does not try that release again by itself.
It has the button "Try again", or "Install anyway" when only the model check failed.
A card without a button is about a release that runs all the same, for which `bumbo doctor` says what is wrong, or about an older one that you went back to from the terminal.
An update that failed before the new release was started, as with no network for the download, or while the Mac slept, is tried three times before the card comes, unless the new release failed its probe.
When another update took a failed one's place before Bumbo read how it ended, as `bumbo update` does while Bumbo is down, no card comes for the first one.
When Bumbo had seen that one begin, it counts as one of the three tries, whatever ended it, and Bumbo tries that release again while it has tries left and is still the newest.
When the update that took its place is to another release, Bumbo does not try the first one again if it may have been in and been left by hand since: the later update went from it, or the self-check file there is now for the first one is from a try other than the last one whose end Bumbo told you of.

When the card says that no self-check was written, or that the self-check failed for the model, the network may have been away in those minutes: press the button once when it is back.
When the card says that the disk has too few bytes free, or that the download failed, press the button once there is room or the network is back.
When it fails again, or for another reason, send the team the card's words, and install nothing over the release that runs.
The team then publishes a new version, and never the same tag again.

When Bumbo goes back to the old release, it looks up what you wrote to the new one.
A message that has no answer there may already have changed the list, so Bumbo does not work on it a second time.
It says in that message's thread that it can't think right now, or, when the message is more than a day old, tells of it in `#needs-you`.
Look at the list then, and write again what is missing.

### An update that does not end

An update takes some minutes.
After an hour without a step, a message in `#needs-you` says that it has stood still.
In quiet hours it waits for their end, and it does not come when the update has ended by then.
Run `bumbo update` with the tag that it names, which starts the update's supervisor again and follows it to its end.
On a Mac:

```sh
sudo -iu bumbo /Users/bumbo/.local/bin/bumbo update <tag>
```

On Linux:

```sh
sudo -iu bumbo /home/bumbo/.local/bin/bumbo update <tag>
```

Bumbo cannot tell of an update that stopped while Bumbo itself was down.
When it has been silent for an hour, run the same command with the tag of the newest release that no card says has failed: it follows the update to its end, or begins it.
When it says that an update to another release is running, run it with that release's tag.
Do the same when Bumbo comes and goes every few minutes, since it looks for a release only after ten minutes without a new start.

The install refuses to run while an update has not ended, and runs again after it.

When that does not end the update either, save the records by hand, take Bumbo out and install it anew.
`deploy/uninstall.sh --save-home` refuses here, since the update may be changing the records.

First stop Bumbo, its update, and Bumbo once more, since the update may have started it in between.
A command that finds nothing to stop prints an error, which is fine.
On a Mac:

```sh
sudo launchctl bootout system/com.chan-software-services.bumbo
sudo launchctl bootout system/com.chan-software-services.bumbo.supervisor
sudo launchctl bootout system/com.chan-software-services.bumbo
```

On Linux:

```sh
sudo systemctl --user -M bumbo@ stop bumbo.service
sudo systemctl --user -M bumbo@ stop 'bumbo-update-*.service'
sudo systemctl --user -M bumbo@ stop bumbo.service
```

Then look, on either system, until no line holds `main.ts`, which takes up to two minutes:

```sh
ps -U bumbo -o command
```

Save the records and the state of the update in one archive, which only you may read:

```sh
(umask 077; set -C; sudo -iu bumbo env COPYFILE_DISABLE=1 tar -czf - home app/state >~/bumbo-saved.tar.gz) && tar -tzf ~/bumbo-saved.tar.gz >/dev/null && echo 'The archive is whole.'
```

Go on only once it has printed `The archive is whole.`
It writes over no archive that is there already: when it stopped half way, delete the file and run it again.
The archive holds neither the bot token nor the Claude login.
It does hold your records, so send it to nobody, the team included; whatever runs as you can read it.

Then take Bumbo out, from the clone:

```sh
sudo ./deploy/uninstall.sh --delete-home
```

Last, reset the bot token as in step 3 of the install, and install from a clone of the tag that the update was to, or a later one, since the update may have changed the records to that release's form:

```sh
sudo ./deploy/install.sh --home ~/bumbo-saved.tar.gz
```

### When talking stops

When Bumbo stops answering in `#chat`, or `#needs-you` marks the harness unsafe with a line that ends `so talking is off.`, switch the harness in the Bumbo server:

```
/harness set claude-code
```

It switches, runs the self-check on the new harness and says whether it passed.
`/bumbo status` shows where Bumbo stands at any time.
When a failure's words ask for another model instead, name it as "Change OpenCode's model" below says.

Both harnesses use the Claude login of the user `bumbo`, so switching does not help when that login has ended.
On a Mac to which you gave a token of `claude setup-token`, Bumbo uses that token and no login: skip the commands here, and make a new token as "The Claude login on a Mac does not hold" below says.
Everywhere else, this says whether the login has ended.
On a Mac:

```sh
sudo -iu bumbo env DISABLE_AUTOUPDATER=1 /Users/bumbo/app/current/node_modules/.bin/claude auth status
```

On Linux:

```sh
sudo -iu bumbo env DISABLE_AUTOUPDATER=1 /home/bumbo/app/current/node_modules/.bin/claude auth status
```

Log in again with this, without running the install, and then restart Bumbo as "Restart, stop and start" below says.
On a Mac, where "The Claude login on a Mac does not hold" below is the way on when it ends again:

```sh
sudo -iu bumbo env DISABLE_AUTOUPDATER=1 /Users/bumbo/app/current/node_modules/.bin/claude auth login
```

On Linux:

```sh
sudo -iu bumbo env DISABLE_AUTOUPDATER=1 /home/bumbo/app/current/node_modules/.bin/claude auth login
```

The code you paste is a secret: clear the terminal right after, on a Mac with Command-K.

### Restart, stop and start

On a Mac:

```sh
sudo -iu bumbo /Users/bumbo/.local/bin/bumbo service restart
sudo -iu bumbo /Users/bumbo/.local/bin/bumbo service stop
sudo -iu bumbo /Users/bumbo/.local/bin/bumbo service start
sudo -iu bumbo /Users/bumbo/.local/bin/bumbo service status
```

On Linux:

```sh
sudo -iu bumbo /home/bumbo/.local/bin/bumbo service restart
sudo -iu bumbo /home/bumbo/.local/bin/bumbo service stop
sudo -iu bumbo /home/bumbo/.local/bin/bumbo service start
sudo -iu bumbo /home/bumbo/.local/bin/bumbo service status
```

A Bumbo that was stopped starts again with the machine.
`bumbo todo import` refuses while the service runs, and says to stop it first.

### Start and stop it by hand

This is for when `bumbo service` itself fails, for instance when `sudo` refuses the user `bumbo`.
To stop it on a Mac:

```sh
sudo launchctl bootout system/com.chan-software-services.bumbo
```

To start it on a Mac, a minute after a stop:

```sh
sudo launchctl enable system/com.chan-software-services.bumbo
sudo launchctl bootstrap system /Library/LaunchDaemons/com.chan-software-services.bumbo.plist
```

To see how it stands on a Mac:

```sh
sudo launchctl print system/com.chan-software-services.bumbo
```

Under `sudo` there is no user bus on Linux, so `bumbo`'s systemd is reached as a machine:

```sh
sudo systemctl --user -M bumbo@ stop bumbo.service
sudo systemctl --user -M bumbo@ start bumbo.service
sudo systemctl --user -M bumbo@ status bumbo.service
```

### Change OpenCode's model

The model is in Bumbo's settings, `settings/bumbo.json` in its home, which you edit as the user `bumbo`.
On a Mac:

```sh
sudo -e -u bumbo /Users/bumbo/home/settings/bumbo.json
```

On Linux:

```sh
sudoedit -u bumbo /home/bumbo/home/settings/bumbo.json
```

The model is `opencode` under `model`, as `claude-agent/sonnet`; leave the rest as it is.
Bumbo reads the file as it starts, so restart it as "Restart, stop and start" above says.
The start's line in `#activity` then names the new model, and the self-check after it says whether the model answers.

### Change the bot token

Reset the token as in step 3 of the install, then write it over the old one, as the user `bumbo`.
On a Mac:

```sh
sudo -e -u bumbo /Users/bumbo/.config/bumbo/secrets.env
```

On Linux:

```sh
sudoedit -u bumbo /home/bumbo/.config/bumbo/secrets.env
```

The bot token is the line `DISCORD_TOKEN=<token>`; leave any other line as it is.
Then restart Bumbo as "Restart, stop and start" above says.

## When the laptop sleeps

While a Mac sleeps, Bumbo answers nothing and posts nothing.
A brief that was due comes within a minute of waking, late.
What you wrote meanwhile is answered once Bumbo has its connection back, unless it is more than a day old by then.
A closed lid puts the Mac to sleep.

To keep it awake while it charges with the lid open, look first at the number that is set now, and note the one after `sleep` under `AC Power`, to put it back later:

```sh
pmset -g custom
```

Then set it to never sleep on the charger:

```sh
sudo pmset -c sleep 0
```

To put it back:

```sh
sudo pmset -c sleep <the number>
```

After a restart with FileVault on, Bumbo starts only once someone has unlocked the disk at the login window.
macOS may show a notice about a background item, which is to be left on.

A Mac host has one limit to know: the sandboxed fetch and browser that later releases are to bring existed only on Linux on 2026-12-14.

## Move Bumbo to another machine

Only one Bumbo may run at a time, so the old one is stopped for good before the new one starts.
The archive holds the records and the settings: the to-do list, the briefs and all that Bumbo wrote down.
It holds neither the bot token nor the Claude login, which you give anew.
Let an update end first.

1. On the old machine, see which release runs, as the end of the path that this prints.

   On a Mac:

   ```sh
   sudo readlink /Users/bumbo/app/current
   ```

   On Linux:

   ```sh
   sudo readlink /home/bumbo/app/current
   ```

2. On the new machine, clone that release's tag or a later one, as step 1 of the install says, and see that the machine has what the install needs:

   ```sh
   sudo ./deploy/install.sh --check
   ```

3. On the old machine, disable Bumbo and stop it.

   On a Mac:

   ```sh
   sudo launchctl disable system/com.chan-software-services.bumbo
   sudo launchctl bootout system/com.chan-software-services.bumbo
   ```

   On Linux:

   ```sh
   sudo systemctl --user -M bumbo@ disable --now bumbo.service
   ```

   Then look, on either system, until no line holds `main.ts`, which takes up to two minutes:

   ```sh
   ps -U bumbo -o command
   ```

4. On the old machine, make the archive, which only you may read, and go on only once it has printed `The archive is whole.`:

   ```sh
   (umask 077; set -C; sudo -iu bumbo env COPYFILE_DISABLE=1 tar -czf - home >~/bumbo-home.tar.gz) && tar -tzf ~/bumbo-home.tar.gz >/dev/null && echo 'The archive is whole.'
   ```

   It writes over no archive that is there already: when it stopped half way, delete the file and run it again.

5. Copy `~/bumbo-home.tar.gz` by hand to your own home directory on the new machine, by a way that only you can read, such as `scp` or a disk of yours.
   On the new machine, keep it yours alone:

   ```sh
   chmod 600 ~/bumbo-home.tar.gz
   ```

6. Reset the bot token as step 3 of the install says, which also locks the old Bumbo out.

7. On the new machine, install from the clone with the archive:

   ```sh
   sudo ./deploy/install.sh --home ~/bumbo-home.tar.gz
   ```

   It asks for the new bot token and for the Claude login, and takes your user id and zone from the archive.
   When it stops, run the same command again.
   It then says `--home was not used: a home is there already.` and goes on, since it has the archive's home from the run before.
   When it says so on the very first run, a Bumbo has lived on this machine, and the install goes on with that one's home: stop it with Control-C, take that Bumbo out as "Take Bumbo out again" below says, and run the command again.

8. Once the new Bumbo has posted its first brief, take the old one out, from a clone on the old machine:

   ```sh
   sudo ./deploy/uninstall.sh --delete-home
   ```

   Then delete the archive on both machines:

   ```sh
   rm ~/bumbo-home.tar.gz
   ```

A move back is the same steps, with the machines the other way round.

## The Claude login on a Mac does not hold

This is for a Mac on which the login of step 5 does not finish, or ends again although you logged in.
Claude Code can make a token instead, which is good for one year:

```sh
sudo -iu bumbo env DISABLE_AUTOUPDATER=1 /Users/bumbo/app/current/node_modules/.bin/claude setup-token
```

Open its link in a browser, sign in, and paste the code back.
It prints the token, which is a secret like the code: send nothing of what it prints to anybody, the team included.
Copy the token, and give it to this command, which shows nothing while you paste it and press Enter:

```sh
sudo -v && (read -rs TOKEN; [ -n "$TOKEN" ] || { echo 'Nothing was saved.'; exit 1; }; printf 'CLAUDE_CODE_OAUTH_TOKEN=%s\n' "$TOKEN" | sudo -iu bumbo sh -c 'umask 077; cd .config/bumbo && { grep -v ^CLAUDE_CODE_OAUTH_TOKEN= secrets.env; cat; } >secrets.new && mv secrets.new secrets.env')
```

When it says `Nothing was saved.`, no token was pasted: copy the token and run the command again.
When it ends without a message, the token is then in `secrets.env`, in place of an older one, and in no history and on no command line.
Clear Terminal right after, with Command-K.

During an install, run `sudo ./deploy/install.sh` again from the clone.
Its step 5 takes the token for the login and says `already done`, and the self-check shows whether the token works.
At any other time, restart Bumbo, and the self-check in `#activity` shows it:

```sh
sudo -iu bumbo /Users/bumbo/.local/bin/bumbo service restart
```

When the year is over, do the same again.

## Take Bumbo out again

The same script takes Bumbo off a Mac and off Linux, from the clone.
You choose what becomes of the records.
To save them in a file first:

```sh
sudo ./deploy/uninstall.sh --save-home ~/bumbo-home.tar.gz
```

To delete them too, which nothing brings back:

```sh
sudo ./deploy/uninstall.sh --delete-home
```

It lists what it will delete and asks `Type remove and press Enter to go on:`, and any other answer changes nothing.
Then it prints one line per part, and last `Bumbo is off this host.`
It goes on past a part that it could not remove, but for the first, which stops Bumbo: when that fails, nothing is saved or deleted.
Either way it can be run again.

On either system it ends every process of the user `bumbo`, and deletes that user with its group and its home: the releases, the bot token, the Claude login, the harness's sessions and the records.
On a Mac it also deletes the two launchd jobs with their files, `/Library/Bumbo`, the `sudo` rule and the logs in `/Library/Logs/Bumbo`.
On Linux it also deletes the service, the supervisor of an update, and the user's linger; the journal keeps the old lines.
While a part of the home could not be deleted, the user is kept with it.

It leaves these, which are yours to delete by hand:

- The clone, and any archive you saved.
- The bot in Discord and its token, which you void with Reset Token.
- On a Mac, the Command Line Tools, and launchd's own note that Bumbo's job is enabled, which does nothing without the job.

`--save-home` makes an archive that only you may read, and that `sudo ./deploy/install.sh --home` takes.
It refuses a file that is there already and a place that is itself to be deleted.
It refuses too while an update has not ended, for which "An update that does not end" above has the way.
Whatever runs as you can read a saved archive, so keep it no longer than you need it.
