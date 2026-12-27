#!/bin/bash
# shellcheck disable=SC2016 # Backticks quote a command for Daniel to read; nothing is to expand.
#
# Takes out all that `deploy/install.sh` made on this host: `sudo ./deploy/uninstall.sh`.
#
# It asks for no record of how far an install came. Each part is taken out when it is there and said
# to be `already gone` when not, so it works after an install that stopped at any step, and a second
# run changes nothing.
#
# It never deletes the records unless told to: with a home there it needs `--save-home <file>` or
# `--delete-home`. Bumbo is stopped before anything is saved or deleted, and the records are saved
# before anything is deleted. When either fails, nothing is deleted.
#
# Like the install it names no system and no door: what is one system's own, each path it deletes
# included, is a constant or a function of that system's file of `deploy/host/`, and what is left of
# the door is a constant of the file of `deploy/door/` that `deploy/door/chosen` names. So this too
# keeps to bash 3.2 and to what every such system's tools know. The manual pages that have the
# options used here: bash(1), grep(1), kill(1), rm(1), tail(1), tar(1), tr(1) and uname(1).
set -euo pipefail

USAGE='Usage: sudo ./deploy/uninstall.sh [--save-home <file> | --delete-home] [--yes]'

fail() {
  echo "$1" >&2
  exit 1
}

usage() {
  echo "$USAGE" >&2
  exit 2
}

save=''
delete=false
yes=false
while (($# > 0)); do
  case "$1" in
    --save-home)
      if [[ -z "${2:-}" ]]; then usage; fi
      save="$2"
      shift 2
      ;;
    --delete-home)
      delete=true
      shift
      ;;
    --yes)
      yes=true
      shift
      ;;
    *) usage ;;
  esac
done
if [[ -n "$save" ]] && "$delete"; then usage; fi

# Prints where this system's own file is, or would be.
host_file() {
  local PATH=/usr/bin:/bin
  echo "$checkout/deploy/host/$(uname -s | tr '[:upper:]' '[:lower:]').sh"
}

need_host() {
  [[ -f "$HOST_FILE" ]] ||
    fail "Bumbo does not install on this host: deploy/host/ has no file for $(uname -s)."
}

updating() {
  local record="$APP/state/update.json"
  [[ -f "$record" && "$(tr -d ' \n' <"$record")" == *'"state":"running"'* ]]
}

is_there() {
  [[ -e "$1" || -L "$1" ]]
}

# What a part ends with that finds nothing to take out.
GONE=99

already_gone() {
  exit "$GONE"
}

# Runs a function in a shell of its own, which ends at its first failure, and sets `outcome` to its
# status and `said` to what it said.
try() {
  set +e
  said="$(
    set -e
    "$@" 2>&1
  )"
  outcome=$?
  set -e
}

# Takes out one part with this function, and says on one line what became of it. It counts a part
# that failed in `failures` and returns, so that the others are tried: only the first ends the
# removal.
at=0
failures=0
part() {
  local what="$1"
  shift
  at=$((at + 1))
  try "$@"
  case "$outcome" in
    0) echo "$at. $what: removed" ;;
    "$GONE") echo "$at. $what: already gone" ;;
    *)
      failures=$((failures + 1))
      echo "$at. $what: not removed: ${said:-it failed with $outcome and said nothing: run this again}" >&2
      ;;
  esac
}

# Deletes these paths. A link goes, and what it names stays.
delete_paths() {
  local path found=false words
  for path in "$@"; do
    if ! is_there "$path"; then continue; fi
    found=true
    words="$(rm -rf "$path" 2>&1)" ||
      fail "$path could not be deleted. See what keeps it, and run this again. It said: $(tail -n 3 <<<"$words")"
  done
  "$found" || already_gone
}

list_processes() {
  user_processes "$1" || fail 'The processes of this host were not listed: run this again.'
}

# Ends the processes of the user `bumbo`, by force those that have not ended after 10 seconds: `all`
# of them, or those `but-the-manager` that `user_processes` then leaves out.
end_processes() {
  local waited=0 signal=TERM left
  left="$(list_processes "$1")"
  if [[ -z "$left" ]]; then already_gone; fi
  while [[ -n "$left" ]]; do
    ((waited < 20)) ||
      fail "The user bumbo still has processes after 20 seconds: restart this host, and run this again. Their ids: ${left//$'\n'/ }"
    if ((waited >= 10)); then signal=KILL; fi
    # One that has ended since it was listed makes this fail.
    if ((waited == 0 || waited >= 10)); then xargs kill -s "$signal" <<<"$left" 2>/dev/null || true; fi
    sleep 1
    waited=$((waited + 1))
    left="$(list_processes "$1")"
  done
}

# The same once some were ended before the records were saved, so there may be none now.
end_later_processes() {
  local left
  left="$(list_processes all)"
  if [[ -n "$left" ]]; then end_processes all; fi
}

# Deletes the home of the user `bumbo`, only when it is that user's own directory.
delete_user_home() {
  local owner words
  is_there "$BUMBO_HOME" || already_gone
  [[ ! -L "$BUMBO_HOME" ]] ||
    fail "$BUMBO_HOME is a link, so it is left alone: see what it names, delete the link by hand, and run this again."
  [[ -d "$BUMBO_HOME" ]] ||
    fail "$BUMBO_HOME is no directory, so it is left alone: see what it is, move it away, and run this again."
  owner="$(owner_of "$BUMBO_HOME")" || fail "$BUMBO_HOME did not say whose it is: run this again."
  # An install that was cut short may have made it, and not yet given it to the user.
  if [[ "$owner" == root ]] && rmdir "$BUMBO_HOME" 2>/dev/null; then return; fi
  [[ "$owner" == bumbo ]] ||
    fail "$BUMBO_HOME belongs to $owner and not to bumbo, so it is left alone: see what is in it, move it away, and run this again."
  words="$(rm -rf "$BUMBO_HOME" 2>&1)" ||
    fail "$BUMBO_HOME could not be deleted, and what is left of it is not whole. See what keeps it, and run this again with --delete-home. It said: $(tail -n 3 <<<"$words")"
}

# Whether a file, given its real directory and its name, is one that the removal deletes or lies
# under one. It asks the disk whether two directories are the same, since one may have two paths, and
# takes no account of capitals in the name, as some disks do not.
goes_too() {
  local above removed
  while IFS= read -r removed; do
    if [[ "$1" -ef "${removed%/*}" &&
      "$(tr '[:upper:]' '[:lower:]' <<<"$2")" == "$(tr '[:upper:]' '[:lower:]' <<<"${removed##*/}")" ]]; then
      return 0
    fi
    above="$1"
    while [[ -n "$above" ]]; do
      if [[ "$above" -ef "$removed" ]]; then return 0; fi
      above="${above%/*}"
    done
  done < <(removed_paths)
  return 1
}

# Prints why records are not to be saved while an update has not ended.
not_while_updating() {
  echo "An update of Bumbo has not ended, so its records may be the new release's: $APP/state/update.json names its tag, and \`sudo -iu bumbo $BUMBO_HOME/.local/bin/bumbo update <tag>\` follows it to its end."
}

# Fails, before anything is changed, unless the records can be saved in the file `save`, and makes
# that path one that holds from every directory.
check_save() {
  local name="${save##*/}" directory=.
  if [[ "$save" == */* ]]; then directory="${save%/*}/"; fi
  [[ -n "$name" ]] || fail "$save names no file. Nothing was changed."
  ! is_there "$save" || fail "$save is there already: name another file. Nothing was changed."
  directory="$(CDPATH='' cd -P "$directory" 2>/dev/null && pwd -P)" ||
    fail "The directory of $save is not there. Nothing was changed."
  save="${directory%/}/$name"
  if goes_too "$directory" "$name"; then
    fail "$save would be deleted with Bumbo: name a file elsewhere. Nothing was changed."
  fi
  [[ -d "$HOME_THERE" && ! -L "$HOME_THERE" ]] ||
    fail "$HOME_THERE is no directory, so it cannot be saved: see what it is. Nothing was changed."
  if updating; then
    fail "$(not_while_updating) Run this again after it, or with --delete-home. Nothing was changed."
  fi
}

# What records that are whole have, whichever step made them.
WHOLE=(.git/HEAD settings/bumbo.json)

# Writes the archive that the install takes with `--home`, for the one who ran `sudo` and nobody
# else, and reads its list back.
save_home() {
  local list kept
  # It is opened only here, and refused when it is there. One host does not let root open a file again
  # to write that was given to another in a directory like `/tmp`.
  umask 077
  set -C
  exec 3>"$save" ||
    fail "$save could not be made: name a file that can, and run this again."
  if [[ -n "${SUDO_UID:-}" ]]; then
    chown "$SUDO_UID:${SUDO_GID:-}" "$save" ||
      fail "$save could not be given to you: delete it, and run this again with a file on another disk."
  fi
  # Without this variable the tar of some systems adds a file `._<name>` beside many a file.
  COPYFILE_DISABLE=1 tar -czf - -C "$BUMBO_HOME" home >&3 ||
    fail "The records were not saved, and $save is not whole: delete it, and run this again with a file on a disk that has room."
  list="$(tar -tzf "$save")" ||
    fail "$save could not be read back, so it is not whole: delete it, and run this again with a file on another disk."
  for kept in "${WHOLE[@]}"; do
    if is_there "$HOME_THERE/$kept" && ! grep -qxF "home/$kept" <<<"$list"; then
      fail "$save does not have home/$kept, so it is not whole: delete it, and run this again."
    fi
  done
}

# Runs a function that comes before anything is deleted, and ends the removal when it fails.
before_deleting() {
  try "$@"
  if ((outcome == 0 || outcome == GONE)); then return; fi
  echo "$said" >&2
  fail 'Nothing was deleted. `sudo ./deploy/install.sh` starts Bumbo again.'
}

# Saves the records once nothing of Bumbo's can write to them.
save_records() {
  local kept
  before_deleting end_processes but-the-manager
  if ((outcome == 0)); then processes_ended=true; fi
  # Such a process may have started a job, or an update, before it ended.
  before_deleting stop_jobs
  if updating; then
    fail "$(not_while_updating) Nothing was saved or deleted: run this again after it."
  fi
  before_deleting save_home
  echo "The records are saved in $save."
  for kept in "${WHOLE[@]}"; do
    if ! is_there "$HOME_THERE/$kept"; then
      echo "They were not whole before that: $HOME_THERE/$kept was not there. The file has all that was."
    fi
  done
}

# Lists what is to go, and goes on only when Daniel says so.
ask() {
  local path answer=''
  echo 'This takes Bumbo off this host. It ends every process of the user bumbo, and deletes:'
  while IFS= read -r path; do
    if is_there "$path"; then echo "  $path"; fi
  done < <(removed_paths)
  echo '  the user bumbo and its group'
  if [[ -n "$save" ]]; then
    echo "The records in $HOME_THERE are saved in $save first."
  elif is_there "$HOME_THERE"; then
    echo "The records in $HOME_THERE are deleted too, and nothing brings them back."
  fi
  printf 'Type remove and press Enter to go on: '
  read -r answer || true
  if [[ "$answer" != remove ]]; then
    echo
    fail 'Nothing was changed.'
  fi
}

checkout="$(cd "$(PATH=/usr/bin:/bin dirname "${BASH_SOURCE[0]}")/.." && pwd)"
HOST_FILE="$(host_file)"
need_host
# shellcheck source=/dev/null # Which file it is depends on the host, and each is checked by itself.
source "$HOST_FILE"
# shellcheck source=/dev/null # Which file it is, `chosen` says, and each is checked by itself.
source "$checkout/deploy/door/$(<"$checkout/deploy/door/chosen").sh"
APP="$BUMBO_HOME/app"
HOME_THERE="$BUMBO_HOME/home"

((EUID == 0)) || fail 'Run it as root: sudo ./deploy/uninstall.sh'

strange="$(why_not_ours)" || exit 1
if [[ -n "$strange" ]]; then
  fail "The ${strange#the }, so it is not the install's. Nothing was changed."
fi

if ! is_there "$HOME_THERE"; then
  if [[ -n "$save" ]]; then echo "There are no records to save: $HOME_THERE is not there."; fi
  save=''
elif [[ -n "$save" ]]; then
  check_save
elif ! "$delete"; then
  echo "The records are in $HOME_THERE: say whether to save them or to delete them." >&2
  usage
fi
if ! "$yes"; then ask; fi
cd /

part "$JOBS_WORDS" stop_jobs
((failures == 0)) || fail 'Nothing was saved or deleted.'
processes_ended=false
if [[ -n "$save" ]]; then save_records; fi

remove_own_parts
if "$processes_ended"; then
  part 'The processes of the user bumbo' end_later_processes
else
  part 'The processes of the user bumbo' end_processes all
fi
part "$BUMBO_HOME" delete_user_home
if is_there "$BUMBO_HOME"; then
  echo "$((at + 1)). The user bumbo and its group: kept, since $BUMBO_HOME is still there" >&2
else
  remove_user
fi

echo 'Not taken out, and yours to delete by hand:'
echo "  this clone, $checkout"
echo "  $DOOR_LEFT"
left_by_hand
((failures == 0)) ||
  fail 'Bumbo is not wholly off this host: do what the lines above say.'
echo 'Bumbo is off this host.'
