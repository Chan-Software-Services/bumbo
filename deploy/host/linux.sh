# shellcheck shell=bash
# shellcheck disable=SC2034,SC2154 # The install uses what this sets, and sets what this uses.
#
# What the install and its removal need of a Linux host with systemd. `deploy/install.sh` and
# `deploy/uninstall.sh` source the file of `deploy/host/` that is named after the system they run
# on, and each such file defines the same constants and functions: those below, but for the ones
# said to be this file's own.
#
# To source it only defines things, since that comes before the install has checked anything. Its
# functions run as root, once the install or the removal is under way, and may use the install's
# `checkout`, `check`, `ok`, `warn`, `bad`, `fail`, `holds`, `updating`, `as_bumbo` and
# `bumbo_write`. One that is said to set `changed` sets it to true in the step that calls it when it
# changed something, and leaves it alone when all was right.
#
# Those under "The removal" at the end are for `deploy/uninstall.sh` alone, and may use its `part`,
# `already_gone`, `delete_paths`, `list_processes` and `fail`.

# The programs the install runs that a host may lack.
NEEDED_PROGRAMS=(curl git journalctl loginctl sha256sum sudo systemctl tar useradd)

# The home directory of the user `bumbo`.
BUMBO_HOME=/home/bumbo

# This kind of host as Node's builds are named, and the key of that build's sum in the `node` entry
# of `deploy/pins.json`.
NODE_BUILD=linux-x64
NODE_PIN_KEY=sha256

# The command that reads a line `<sha256>  <file>` and fails, saying so, unless the file has that
# sum. It says nothing of one that has.
SUM_CHECK=(sha256sum --check --quiet)

# What the lines of steps 1 and 4 are about, and that of step 7 with `--ci` and without it.
USER_WORDS='The user bumbo, its home at 700 and linger'
HOME_WORDS="The home, OpenCode's config and bumbo.service"
ENABLED_WORDS='bumbo.service enabled, and bumbo doctor'
STARTED_WORDS='bumbo.service enabled and started, and its self-check'

# What the line of the removal's first part is about.
JOBS_WORDS="Bumbo's service, and the supervisor of an update"

# This file's own: where the unit is installed.
UNIT="$BUMBO_HOME/.config/systemd/user/bumbo.service"

# This file's own. Under sudo there is no user bus, so the manager of `bumbo`'s units is reached as
# a machine.
user_systemctl() {
  systemctl --user -M bumbo@ "$@"
}

# All that is checked of the host before step 1. It changes nothing, says `ok`, `warn` or `bad` of
# each check, and may fail at the first that keeps the install from going on, but not with `--check`.
host_checks() {
  local needed
  for needed in "${NEEDED_PROGRAMS[@]}"; do
    if command -v "$needed" >/dev/null; then
      ok "The program $needed"
    elif "${check:-false}"; then
      bad "The program $needed" 'install it, and run this again'
    else
      fail "The install needs $needed, which this host does not have."
    fi
  done
}

# Prints a file's or a directory's mode as `chmod` takes it, such as 700. Fails when it is not there.
mode_of() {
  stat -c %a "$1"
}

# Prints when a file was last written, in seconds since the epoch. Fails when it is not there.
written_at() {
  stat -c %Y "$1"
}

# Prints the name of the user a file or a directory belongs to. Fails when it is not there.
owner_of() {
  stat -c %U "$1"
}

# Prints what keeps a user `bumbo` that is there from being the install's, in words that start with
# "the user bumbo", or nothing.
why_not_ours() {
  local record
  record="$(getent passwd bumbo)" || return 0
  if [[ "$(cut -d: -f6 <<<"$record")" != "$BUMBO_HOME" ]]; then
    echo "the user bumbo is there, but its home is not $BUMBO_HOME"
  elif [[ "$(cut -d: -f7 <<<"$record")" != /bin/bash ]]; then
    echo 'the user bumbo is there, but its shell is not /bin/bash'
  fi
}

# Step 1: the user `bumbo` with the home `BUMBO_HOME`, which only it can read, and what its service
# needs to run while nobody is logged in. Fails on a user `bumbo` that is not the install's. Sets
# `changed`.
make_user() {
  local waited=0 wrong
  if ! id -u bumbo >/dev/null 2>&1; then
    useradd -m -s /bin/bash bumbo
    changed=true
  fi
  wrong="$(why_not_ours)"
  if [[ -n "$wrong" ]]; then fail "The ${wrong#the }."; fi
  if [[ "$(mode_of "$BUMBO_HOME")" != 700 ]]; then
    chmod 700 "$BUMBO_HOME"
    changed=true
  fi
  if [[ "$(loginctl show-user bumbo --property=Linger --value 2>/dev/null || true)" != yes ]]; then
    loginctl enable-linger bumbo
    changed=true
  fi
  # Linger starts the user's manager, which steps 4, 6 and 7 talk to.
  until user_systemctl show-environment >/dev/null 2>&1; do
    ((waited < 30)) || fail "bumbo's systemd did not answer in 30 seconds: systemctl --user -M bumbo@ show-environment"
    sleep 1
    waited=$((waited + 1))
  done
}

# Puts in place the files that tell the host of the service, as HEAD has them. Starts nothing. Sets
# `changed`.
write_service() {
  local unit
  unit="$(git -C "$checkout" show HEAD:deploy/bumbo.service)"
  if ! holds "$UNIT" "$unit"; then
    echo "$unit" | as_bumbo bumbo_write .config/systemd/user/bumbo.service
    user_systemctl daemon-reload
    changed=true
  fi
}

# Has the host start the service whenever it boots. Starts nothing now. Sets `changed`.
service_enable() {
  if [[ "$(user_systemctl is-enabled bumbo.service 2>/dev/null || true)" != enabled ]]; then
    user_systemctl enable bumbo.service
    changed=true
  fi
}

# Prints `running`, `waiting` for a service that is about to start again, or `stopped`.
service_state() {
  case "$(user_systemctl is-active bumbo.service || true)" in
    active) echo running ;;
    activating) echo waiting ;;
    *) echo stopped ;;
  esac
}

# Starts the service, and leaves one that runs as it is.
service_start() {
  user_systemctl start bumbo.service
}

# Returns once the service has ended.
service_stop() {
  user_systemctl stop bumbo.service
}

# Starts the service, and one that runs is stopped first.
service_restart() {
  user_systemctl restart bumbo.service
}

# Prints when the service that runs was started, in seconds since the epoch, or no number when the
# host does not say.
service_started_at() {
  local started
  started="$(user_systemctl show bumbo.service --timestamp=unix --property=ActiveEnterTimestamp --value)"
  echo "${started#@}"
}

# Prints what the service has logged since that time, in seconds since the epoch.
log_since() {
  journalctl "_UID=$(id -u bumbo)" --since "@$1" --output cat --no-pager
}

# Prints the command that shows Daniel the service's log, for the end of a line that says "see".
log_name() {
  echo "sudo journalctl _UID=$(id -u bumbo)"
}

# Step 7, once Bumbo runs and unless an update is under way: tries what an update needs of the host
# to stop and start Bumbo, and fails when it does not work. An update of a systemd host asks the
# user's own manager, which step 7 has just used.
try_supervisor() {
  :
}

# Prints, on stderr, how to go on after an install that ended at step 1 or later without being done.
# What each step says when it fails is enough here.
way_on() {
  :
}

# The removal.

# Prints each path that the removal deletes, a line each. All of them are constants.
removed_paths() {
  echo "$BUMBO_HOME"
}

# This file's own: whether the manager of `bumbo`'s units runs. To ask that manager would start it,
# and with it a service that is enabled.
manager_runs() {
  local uid
  uid="$(id -u bumbo 2>/dev/null)" || return 1
  case "$(systemctl is-active "user@$uid.service" || true)" in
    inactive | failed) return 1 ;;
  esac
}

# This file's own: lists the service and the supervisors of updates that run, or are about to.
live_units() {
  user_systemctl list-units --state=active,reloading,activating,deactivating --plain --no-legend \
    --full bumbo.service 'bumbo-update-*.service'
}

# Stops the service and the supervisor of an update, and fails unless both are seen to have
# stopped. Each may start the other, so the service is stopped once more after the supervisor.
stop_jobs() {
  local live unit
  manager_runs || already_gone
  live="$(live_units)" ||
    fail "bumbo's systemd did not say whether Bumbo runs: restart this host, and run this again."
  if [[ -z "$live" ]]; then already_gone; fi
  # What counts is that they are gone, whatever this says of one that is not there.
  for unit in bumbo.service 'bumbo-update-*.service' bumbo.service; do
    user_systemctl stop "$unit" >/dev/null 2>&1 || true
  done
  live="$(live_units)" ||
    fail "bumbo's systemd did not say whether Bumbo has stopped: restart this host, and run this again."
  [[ -z "$live" ]] || fail "Bumbo did not stop: run this again. Still there: $live"
}

# Prints the process ids of the user `bumbo`, a line each: `all` of them, or those
# `but-the-manager`, which is the system's own manager of that user's jobs. Without it an install
# after a removal that stopped would not start Bumbo again.
user_processes() {
  ps -e -o user= -o pid= -o comm= | awk -v which="$1" '
    $1 == "bumbo" && !(which == "but-the-manager" && ($3 == "systemd" || $3 == "(sd-pam)")) { print $2 }
  '
}

# This file's own. `show-user` fails too for a user who neither lingers nor is logged in, so
# whether logind answers at all is asked by itself.
linger_off() {
  if [[ "$(loginctl show-user bumbo --property=Linger --value 2>/dev/null || true)" != yes ]]; then
    loginctl list-users >/dev/null 2>&1 ||
      fail 'The host did not say whether bumbo lingers: restart it, and run this again.'
    already_gone
  fi
  loginctl disable-linger bumbo || fail 'Linger could not be turned off: run this again.'
}

# Takes out, with a `part` for each, what the install made outside the home of `bumbo`, but for the
# user and its group.
remove_own_parts() {
  part 'Linger for the user bumbo' linger_off
}

# This file's own. `userdel` takes the group with it, where the host is not set to keep it. It is
# given no `-r`: the home went before, by the constant and not by what the user's record says.
delete_user() {
  local found=false
  if getent passwd bumbo >/dev/null; then
    found=true
    userdel bumbo || fail 'The user bumbo could not be deleted: run this again.'
  fi
  if getent group bumbo >/dev/null; then
    found=true
    groupdel bumbo || fail 'The group bumbo could not be deleted: run this again.'
  fi
  "$found" || already_gone
}

# Takes out the user `bumbo` and its group, with a `part` for each step of it.
remove_user() {
  part 'The user bumbo with its group' delete_user
}

# Prints a line for each thing of this kind of host that the removal leaves, beside what it leaves
# on every host.
left_by_hand() {
  :
}
