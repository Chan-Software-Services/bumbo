#!/bin/bash
# Daniel's install of Bumbo: `sudo ./deploy/install.sh` from a checkout whose HEAD is a release
# tag. It installs that commit, as `git archive HEAD` writes it, for the user `bumbo`.
#
# A rerun changes nothing that is already right: each of the seven steps ends with a line that
# says "done", "already done" when it changed nothing, or why it was skipped.
#
# It stops at step 2, without moving `current`, while an update has not ended, and when `current`
# names a later release than HEAD's. It looks for both before it builds a release and again before
# it points `current` at it. An update to HEAD's own tag that begins while the install builds uses
# the same `releases/<name>.partial`, so either build can break the other.
#
# With `--home` it takes the home of another host from an archive, where this one has none yet.
# With `--check` it says of each thing it needs of the host whether it is there, and changes nothing.
#
# It is the same on every system it installs on, and names none: what is one system's own is in that
# system's file of `deploy/host/`, which says of each of its functions what this may expect of it.
# So this keeps to bash 3.2 and to what every such system's tools know. The manual pages that have
# the options used here: bash(1), curl(1), date(1), git(1), grep(1), ln(1), mkdir(1), mktemp(1),
# rm(1), sort(1), sudo(8), tail(1), tar(1), tr(1) and uname(1).
#
# Under the home of `bumbo`, root makes or changes that directory itself and nothing else, and what
# it reads there it only compares: none of it goes on to a file or to the terminal. Every other write
# there, and every program run from there, is `bumbo`'s own: `as_bumbo` runs one of the functions
# named `bumbo_*` as that user, in a shell of its own, so such a function uses nothing of this
# script but its arguments and its stdin.
set -euo pipefail

USAGE='Usage: sudo ./deploy/install.sh [--import <file> | --home <archive>] [--ci] [--check]'

fail() {
  echo "$1" >&2
  exit 1
}

ci=false
check=false
import=''
archive=''
while (($# > 0)); do
  case "$1" in
    --ci)
      ci=true
      shift
      ;;
    --check)
      check=true
      shift
      ;;
    --import | --home)
      if [[ -z "${2:-}" ]]; then
        echo "$USAGE" >&2
        exit 2
      fi
      if [[ "$1" == --home ]]; then archive="$2"; else import="$2"; fi
      shift 2
      ;;
    *)
      echo "$USAGE" >&2
      exit 2
      ;;
  esac
done
# An import fills a list that nothing has filled yet, and a home that comes from an archive has its own.
if [[ -n "$import" && -n "$archive" ]]; then
  echo "$USAGE" >&2
  exit 2
fi

# Prints where this system's own file is, or would be.
host_file() {
  local PATH=/usr/bin:/bin
  echo "$checkout/deploy/host/$(uname -s | tr '[:upper:]' '[:lower:]').sh"
}

need_host() {
  [[ -f "$HOST_FILE" ]] ||
    fail "Bumbo does not install on this host: deploy/host/ has no file for $(uname -s)."
}

# What the host's checks say. A check that passed, or that only warns, is told with `--check` alone,
# and one that failed always, with what to do about it.
failed_checks=0

ok() {
  if "${check:-false}"; then echo "ok    $1"; fi
}

warn() {
  if "${check:-false}"; then echo "warn  $1"; fi
}

bad() {
  failed_checks=$((failed_checks + 1))
  if "${check:-false}"; then echo "FAIL  $1: $2"; else echo "FAIL  $1: $2" >&2; fi
}

# Runs every check of the host. With `--check` that is all this script does; else a failed one ends
# it here, before step 1.
check_host() {
  host_checks
  if "$check"; then
    if ((failed_checks > 0)); then
      echo "This host is not ready: $failed_checks checks failed. Nothing was changed."
      exit 1
    fi
    echo 'This host is ready. Nothing was changed.'
    exit 0
  fi
  ((failed_checks == 0)) || exit 1
}

# Says where the script was when a command failed that it has no words for. The command is printed
# as the script has it, with no variable's value in it, so nothing secret is. A subshell leaves it to
# the shell that waits for it, which fails too.
unplanned() {
  local where="line $1"
  if ((BASH_SUBSHELL > 0)); then return; fi
  if [[ "$2" != "${BASH_SOURCE[0]}" ]]; then where="$where of ${2##*/}"; fi
  if ((at > 0)); then where="at step $at, $where"; else where="before step 1, $where"; fi
  echo "Stopped $where: $3" >&2
}

ended() {
  if (($1 != 0 && at > 0)); then way_on; fi
}

# The trap calls one function, with all it needs as arguments: in bash 3.2 what is said of the
# failed command is gone once the trap has run a command. That bash also has another line than the
# failed command's in the trap, so there each command's line is kept, of which the last is the call
# of `unplanned` itself. `at` is the step that is being taken, or 0 before the first.
watch_failures() {
  at=0
  set -E
  if ((BASH_VERSINFO[0] < 4)); then
    line_before=0 line_now=0
    set -T
    trap 'line_before=$line_now line_now=$LINENO' DEBUG
    trap 'unplanned "$line_before" "${BASH_SOURCE[0]}" "$BASH_COMMAND"' ERR
  else
    trap 'unplanned "$LINENO" "${BASH_SOURCE[0]}" "$BASH_COMMAND"' ERR
  fi
  trap 'ended "$?"' EXIT
}

# The host's file comes before any other program is run, since it may say where programs are looked
# for. Until then that is only where a system keeps its own.
checkout="$(cd "$(PATH=/usr/bin:/bin dirname "${BASH_SOURCE[0]}")/.." && pwd)"
HOST_FILE="$(host_file)"
# shellcheck source=/dev/null # Which file it is depends on the host, and each is checked by itself.
if [[ -f "$HOST_FILE" ]]; then source "$HOST_FILE"; fi

# Goes on as root, on a host that Bumbo installs on and that lacks nothing.
need_ready_host() {
  ((EUID == 0)) || fail 'Run it as root: sudo ./deploy/install.sh'
  need_host
  watch_failures
  check_host
}

# The host is checked once the release has its name, but a Git that does not run gives none. A host
# may have a `git` that only fails until its tools are installed, and its checks say what to do.
git --version >/dev/null 2>&1 || need_ready_host

# Git says in its own words what is wrong with a checkout that is none, or that has no commit.
commit="$(git -C "$checkout" rev-parse --short HEAD)"

# The release's name is its directory's under releases/, and what Bumbo calls itself.
if "$ci"; then
  name="ci-$commit"
elif ! name="$(git -C "$checkout" describe --tags --exact-match 2>/dev/null)"; then
  # shellcheck disable=SC2016 # The backticks quote a command for Daniel to read; nothing is to expand.
  fail 'HEAD is no release tag: `git describe --tags --exact-match` names none. Check out a release tag and run this again.'
fi
[[ "$name" =~ ^[A-Za-z0-9][A-Za-z0-9._-]*$ ]] || fail "The tag $name cannot name a directory."

need_ready_host

if [[ -n "$import" ]]; then
  [[ -f "$import" ]] || fail "--import: $import is no file."
  import="$(realpath "$import")"
fi
if [[ -n "$archive" ]]; then
  [[ -f "$archive" ]] || fail "--home: $archive is no file."
  archive="$(realpath "$archive")"
fi

# The Node every release runs on: `.nvmrc` names it, and `deploy/pins.json` holds its tarball's sum.
node_version="$(git -C "$checkout" show HEAD:.nvmrc)"
[[ "$node_version" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || fail ".nvmrc names no Node version: $node_version"
pins="$(git -C "$checkout" show HEAD:deploy/pins.json | tr -d ' \n')"
node_entry='"node":\{([^}]*)\}'
node_sum="\"$NODE_PIN_KEY\":\"([0-9a-f]{64})\""
if [[ "$pins" =~ $node_entry && "${BASH_REMATCH[1]}" == *"\"version\":\"$node_version\""* && "${BASH_REMATCH[1]}" =~ $node_sum ]]; then
  node_sha256="${BASH_REMATCH[1]}"
else
  fail "deploy/pins.json pins no Node $node_version with its sha256, which .nvmrc asks for."
fi

APP="$BUMBO_HOME/app"
RELEASE="$APP/releases/$name"
SECRETS="$BUMBO_HOME/.config/bumbo/secrets.env"
SETTINGS="$BUMBO_HOME/home/settings/bumbo.json"
OPENCODE_CONFIG="$BUMBO_HOME/.config/opencode/opencode.jsonc"
BUMBO="$BUMBO_HOME/.local/bin/bumbo"
NODE_NAME="node-v$node_version-$NODE_BUILD"
NODE_BIN="$APP/runtime/$NODE_NAME/bin"
CHECK="$APP/state/selfcheck-$name.json"

TOKEN_PROMPT='Bot token (press Reset Token in the Discord developer portal first and paste the new one here only):'
# What `--ci` answers in Daniel's place. Neither is anyone's: Discord takes no such token.
CI_TOKEN='ci-fake-token'
CI_USER_ID='100000000000000000'
# What Bumbo says, in its log, when its bot has not been invited yet.
NO_SERVER='The bot is in no server'
# How long step 7 waits for a self-check, whose two turns alone may take 6 minutes.
CHECK_WAIT_MINUTES=8

# Bumbo's checkout may be closed to `bumbo`, and a shell wants a directory it can read.
cd /

# One line a step: its number, what it is about, and whether it changed anything.
step() {
  printf '%s. %s: %s\n' "$1" "$2" "$3"
}

outcome() {
  if "$1"; then echo 'done'; else echo 'already done'; fi
}

# Whether a file is there with exactly this content.
holds() {
  [[ -f "$1" && "$(<"$1")" == "$2" ]]
}

# Bash takes a stdin that is a socket, as over ssh with no terminal, for a remote login and reads the
# user's startup files, whose words would mix with the function's: hence `--norc`.
as_bumbo() {
  local fn="$1"
  shift
  sudo -u bumbo -H -- bash --norc -eu -o pipefail -c "$(declare -f "$fn")"$'\n'"$fn \"\$@\"" "$fn" "$@"
}

# Bumbo's own command, as Daniel runs it: in a login shell of `bumbo`'s.
run_bumbo() {
  sudo -iu bumbo "$BUMBO" "$@"
}

# Writes its stdin to a file under the home, whole or not at all. `private` keeps it to `bumbo` by
# the file's own mode, set while it is empty: a umask does not, under a directory whose ACL gives
# new files their mode.
bumbo_write() {
  local file="$HOME/$1"
  mkdir -p "$(dirname "$file")"
  rm -f "$file.tmp"
  : >"$file.tmp"
  if [[ "${2:-}" == private ]]; then chmod 600 "$file.tmp"; fi
  cat >>"$file.tmp"
  mv "$file.tmp" "$file"
}

bumbo_read() {
  cat "$HOME/$1"
}

bumbo_remove() {
  rm -f "$HOME/$1"
}

bumbo_mode() {
  chmod "$1" "$HOME/$2"
}

# Fetches the Node of this version, and puts it in place only when it has the pinned sum. The rest
# of its arguments are the command that checks a sum, the host's `SUM_CHECK`.
bumbo_node() {
  local version="$1" name="$2" sha256="$3" runtime="$HOME/app/runtime"
  shift 3
  mkdir -p "$runtime"
  work="$(mktemp -d "$runtime/fetching-XXXXXX")"
  trap 'rm -rf "$work"' EXIT
  curl --fail --silent --show-error --location --max-time 600 \
    --output "$work/$name.tar.gz" "https://nodejs.org/dist/v$version/$name.tar.gz"
  echo "$sha256  $work/$name.tar.gz" | "$@"
  tar -xzf "$work/$name.tar.gz" -C "$work"
  rm -rf "${runtime:?}/$name"
  mv "$work/$name" "$runtime/$name"
}

# Builds the release from the archive on its stdin, and gives it its name only once it is whole, in
# the place of whatever had that name.
bumbo_release() {
  local name="$1" node_bin="$2" releases="$HOME/app/releases"
  local partial="$releases/$name.partial"
  mkdir -p "$releases"
  rm -rf "$partial"
  mkdir "$partial"
  tar -xf - -C "$partial"
  cd "$partial"
  PATH="$node_bin:$PATH" npm ci --omit=dev
  "$node_bin/node" scripts/fetch-opencode.ts
  cd /
  rm -rf "${releases:?}/$name"
  mv "$partial" "$releases/$name"
}

# Points `current` at the release, and makes the state directory. Each link is replaced by a rename,
# which is Node's: `mv` would move the new link into the directory that the old one names.
bumbo_point() {
  local app="$HOME/app" node="$2/node"
  local rename='require("node:fs").renameSync(process.argv[1], process.argv[2])'
  ln -sfn "$app/releases/$1" "$app/current.new"
  "$node" -e "$rename" "$app/current.new" "$app/current"
  mkdir -p "$HOME/.local/bin"
  ln -sfn "$app/current/bin/bumbo" "$HOME/.local/bin/bumbo.new"
  "$node" -e "$rename" "$HOME/.local/bin/bumbo.new" "$HOME/.local/bin/bumbo"
  mkdir -p "$app/state"
  chmod 700 "$app/state"
}

# Puts the home of the archive on its stdin in place, once it is seen to be one. No name that starts
# with `._` is unpacked: some `tar`s put a file's attributes into such a file beside it, and
# one among the refs of `.git` would harm the records' history.
bumbo_fill_home() {
  local part whole=true
  work="$HOME/home.partial"
  rm -rf "$work"
  trap 'rm -rf "$work"' EXIT
  mkdir "$work"
  tar -xzf - -C "$work" --exclude '._*'
  for part in home/.git home/settings/bumbo.json; do
    if [[ ! -e "$work/$part" ]]; then
      echo "The archive holds no $part." >&2
      whole=false
    fi
  done
  "$whole"
  mv "$work/home" "$HOME/home"
}

# Makes the home, or leaves the one that is there, and says which: "written" or "already there".
bumbo_home() {
  local release="$HOME/app/releases/$1" node_bin="$2"
  shift 2
  "$node_bin/node" "$release/scripts/create-home.ts" "$HOME/home" "$release/deploy/SOUL.template.md" "$@"
}

# Whether the home has had its import. The import fills a list that has no day file, once, and its
# commit stays in the home's history.
bumbo_imported() {
  [[ -n "$(git -C "$HOME/home" log --max-count=1 --format=%h --grep='^todo: import ')" ]]
}

# `claude auth <verb>` with the release's pinned Claude Code, which must stay the pinned one.
bumbo_claude() {
  cd "$HOME"
  DISABLE_AUTOUPDATER=1 exec "$HOME/app/current/node_modules/.bin/claude" auth "$@"
}

step_user() {
  local changed=false
  make_user
  step 1 "$USER_WORDS" "$(outcome "$changed")"
}

# Whether the first release tag is a later version than the second. No other name has a place in
# that order.
later() {
  local version='^v[0-9]+\.[0-9]+\.[0-9]+$'
  [[ "$1" =~ $version && "$2" =~ $version && "$1" != "$2" &&
    "$(printf '%s\n' "$1" "$2" | sort -V | tail -n 1)" == "$1" ]]
}

# Whether an update is recorded as one that has not ended.
updating() {
  local record="$APP/state/update.json"
  [[ -f "$record" && "$(tr -d ' \n' <"$record")" == *'"state":"running"'* ]]
}

# Stops the install where step 2 may not move `current`, and reads into step_release's `current`
# what it names. An update moves it itself, so the install moves it neither under one nor back past
# one.
look_at_current() {
  if updating; then
    fail "An update of Bumbo has not ended: $APP/state/update.json names its tag, and \`sudo -iu bumbo $BUMBO update <tag>\` follows it to its end. Run this again after it."
  fi
  current="$(readlink "$APP/current" 2>/dev/null || true)"
  if later "${current##*/}" "$name"; then
    fail "$APP/current names a later release than $name: check out that release's tag and run this again. \`sudo readlink $APP/current\` names it."
  fi
}

step_release() {
  local changed=false current
  look_at_current
  if [[ ! -x "$NODE_BIN/node" ]]; then
    as_bumbo bumbo_node "$node_version" "$NODE_NAME" "$node_sha256" "${SUM_CHECK[@]}"
    changed=true
  fi
  # A release that `current` does not name is built, over one that is there: an update names a
  # release's directory before its install has ended.
  if [[ ! -d "$RELEASE" || "$current" != "$RELEASE" ]]; then
    git -C "$checkout" archive HEAD | as_bumbo bumbo_release "$name" "$NODE_BIN"
    changed=true
    # An update may have begun, and even ended, while it built.
    look_at_current
  fi
  if [[ "$current" != "$RELEASE" ||
    "$(readlink "$BUMBO" 2>/dev/null || true)" != "$APP/current/bin/bumbo" ||
    "$(mode_of "$APP/state" 2>/dev/null || true)" != 700 ]]; then
    as_bumbo bumbo_point "$name" "$NODE_BIN"
    changed=true
  fi
  step 2 "Node $node_version and the release $name" "$(outcome "$changed")"
}

# What Daniel is asked once: the answers a rerun finds written are not asked for again.
answers=()
step_answers() {
  local changed=false token='' user_id='' zone=''
  if [[ -n "$archive" ]]; then
    if [[ -e "$BUMBO_HOME/home" ]]; then
      echo '--home was not used: a home is there already.'
    else
      # Root opens the archive, which `bumbo` may not read.
      as_bumbo bumbo_fill_home <"$archive" ||
        fail "--home: $archive is no archive of a home, and nothing of it was put in place."
      changed=true
    fi
  fi
  if ! grep -qs '^DISCORD_TOKEN=.' "$SECRETS"; then
    if "$ci"; then
      token="$CI_TOKEN"
    else
      until [[ "$token" =~ ^[A-Za-z0-9._-]+$ ]]; do
        read -rs -p "$TOKEN_PROMPT " token || fail 'No bot token was given.'
        echo >&2
      done
    fi
    # Through a pipe from a builtin: the token is on no command line.
    printf 'DISCORD_TOKEN=%s\n' "$token" | as_bumbo bumbo_write .config/bumbo/secrets.env private
    changed=true
  elif [[ "$(mode_of "$SECRETS")" != 600 ]]; then
    as_bumbo bumbo_mode 600 .config/bumbo/secrets.env
    changed=true
  fi
  if [[ ! -e "$SETTINGS" ]]; then
    if "$ci"; then
      user_id="$CI_USER_ID"
    else
      until [[ "$user_id" =~ ^[0-9]+$ ]]; do
        read -r -p "Daniel's Discord user id (digits only): " user_id || fail 'No user id was given.'
      done
      read -r -p 'Zone (default Asia/Taipei): ' zone || fail 'No zone was given.'
    fi
    # The home's first settings, which step 4 writes with the home.
    answers=("$user_id" "${zone:-Asia/Taipei}")
    changed=true
  fi
  step 3 "The bot token, Daniel's user id and the zone" "$(outcome "$changed")"
}

step_home() {
  local changed=false said
  said="$(as_bumbo bumbo_home "$name" "$NODE_BIN" ${answers[@]+"${answers[@]}"})"
  if [[ "$said" == written ]]; then changed=true; fi
  # OpenCode reads `update` in the user's own config only, never in a turn's.
  if ! holds "$OPENCODE_CONFIG" '{ "update": "disable" }'; then
    echo '{ "update": "disable" }' | as_bumbo bumbo_write .config/opencode/opencode.jsonc
    changed=true
  fi
  write_service
  step 4 "$HOME_WORDS" "$(outcome "$changed")"
}

step_login() {
  local changed=false
  # A token that is not empty, with or without quotes, as Bumbo reads `secrets.env`.
  local token='^[[:space:]]*CLAUDE_CODE_OAUTH_TOKEN[[:space:]]*=[[:space:]]*["'"'"']?[^"'"'"'[:space:]]'
  if "$ci"; then
    step 5 'The Claude login' 'skipped with --ci'
    return
  fi
  # Claude Code uses such a token before any login of its own.
  if grep -Eqs "$token" "$SECRETS"; then
    step 5 'The Claude login' 'already done'
    return
  fi
  if ! as_bumbo bumbo_claude status >/dev/null 2>&1; then
    as_bumbo bumbo_claude login
    as_bumbo bumbo_claude status >/dev/null 2>&1 ||
      fail 'The Claude login did not finish: run the install again.'
    changed=true
  fi
  step 5 'The Claude login' "$(outcome "$changed")"
}

step_import() {
  local status=0 state stopped=false
  if "$ci"; then
    step 6 'The to-do import' 'skipped with --ci'
    return
  fi
  if [[ -z "$import" ]]; then
    step 6 'The to-do import' 'skipped without --import'
    return
  fi
  if as_bumbo bumbo_imported; then
    step 6 'The to-do import' 'already done'
    return
  fi
  # A running Bumbo holds the store, and the import asks for it; so would one about to start again.
  state="$(service_state)"
  if [[ "$state" == running || "$state" == waiting ]]; then
    service_stop
    stopped=true
  fi
  as_bumbo bumbo_write app/state/todo-import.md private <"$import"
  run_bumbo todo import "$APP/state/todo-import.md" || status=$?
  as_bumbo bumbo_remove app/state/todo-import.md
  if ((status != 0)); then
    # The import has said why. Step 7 is not reached, so the Bumbo stopped here is started here.
    if "$stopped"; then service_start; fi
    exit "$status"
  fi
  step 6 'The to-do import' 'done'
}

# Whether a self-check's file says that the model answered and that the harness is safe.
passed() {
  local said
  said="$(tr -d ' \n' <<<"$1")"
  [[ "$said" == *'"model":true'* && "$said" == *'"probe":"pass"'* ]]
}

# Whether the Bumbo that runs is this release with its self-check passed. The file carries the
# release's name, and one written since the service started is the running Bumbo's own.
checked() {
  local started state
  # A state that the host cannot tell has been said why, and is not one of a stopped Bumbo.
  state="$(service_state)" || exit 1
  [[ "$state" == running ]] || return 1
  started="$(service_started_at)"
  [[ "$started" =~ ^[0-9]+$ && -e "$CHECK" && "$(written_at "$CHECK")" -ge "$started" ]] || return 1
  passed "$(as_bumbo bumbo_read "app/state/selfcheck-$name.json")"
}

step_start() {
  local changed=false since=0 deadline log invited=false said
  service_enable
  run_bumbo doctor ||
    fail 'bumbo doctor found the host not as the install leaves it: see its lines above.'
  if "$ci"; then
    step 7 "$ENABLED_WORDS" "$(outcome "$changed")"
    return
  fi

  # Any other Bumbo is started again: an older release, one that never checked itself, and one
  # whose check failed, which this start gives another.
  if ! checked; then
    since="$(date +%s)"
    service_restart
    changed=true
  fi
  deadline=$((SECONDS + CHECK_WAIT_MINUTES * 60))
  until [[ -e "$CHECK" && "$(written_at "$CHECK")" -ge "$since" ]]; do
    if ((SECONDS >= deadline)); then
      fail "No self-check of $name after $CHECK_WAIT_MINUTES minutes: see $(log_name)"
    fi
    log="$(log_since "$since" || true)"
    if ! "$invited" && [[ "$log" == *"$NO_SERVER"* ]]; then
      echo 'The bot is in no server yet. Invite it to yours with this link; Bumbo tries again every 30 seconds:'
      run_bumbo invite-url
      invited=true
      deadline=$((SECONDS + CHECK_WAIT_MINUTES * 60))
    fi
    sleep 2
  done
  said="$(as_bumbo bumbo_read "app/state/selfcheck-$name.json")"
  echo "$said"
  passed "$said" ||
    fail "The self-check of $name did not pass: see it above, and $(log_name)"
  try_supervisor
  step 7 "$STARTED_WORDS" "$(outcome "$changed")"
}

take_steps() {
  local taken
  for taken in user release answers home login import start; do
    at=$((at + 1))
    "step_$taken"
  done
}

take_steps
