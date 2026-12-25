#!/usr/bin/env bash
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
# Under /home/bumbo, root changes that directory's own mode and nothing else, and what it reads
# there it only compares: none of it goes on to a file or to the terminal. Every other write there,
# and every program run from there, is `bumbo`'s own: `as_bumbo` runs one of the functions named
# `bumbo_*` as that user, in a shell of its own, so such a function uses nothing of this script but
# its arguments and its stdin.
set -euo pipefail

USAGE='Usage: sudo ./deploy/install.sh [--import <file>] [--ci]'

fail() {
  echo "$1" >&2
  exit 1
}

ci=false
import=''
while (($# > 0)); do
  case "$1" in
    --ci)
      ci=true
      shift
      ;;
    --import)
      if (($# < 2)); then
        echo "$USAGE" >&2
        exit 2
      fi
      import="$2"
      shift 2
      ;;
    *)
      echo "$USAGE" >&2
      exit 2
      ;;
  esac
done

checkout="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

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

((EUID == 0)) || fail 'Run it as root: sudo ./deploy/install.sh'

for needed in curl git journalctl loginctl sha256sum sudo systemctl tar useradd; do
  command -v "$needed" >/dev/null || fail "The install needs $needed, which this host does not have."
done

if [[ -n "$import" ]]; then
  [[ -f "$import" ]] || fail "--import: $import is no file."
  import="$(realpath "$import")"
fi

# The Node every release runs on: `.nvmrc` names it, and `deploy/pins.json` holds its tarball's sum.
node_version="$(git -C "$checkout" show HEAD:.nvmrc)"
[[ "$node_version" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || fail ".nvmrc names no Node version: $node_version"
pins="$(git -C "$checkout" show HEAD:deploy/pins.json | tr -d ' \n')"
node_entry='"node":\{([^}]*)\}'
node_sum='"sha256":"([0-9a-f]{64})"'
if [[ "$pins" =~ $node_entry && "${BASH_REMATCH[1]}" == *"\"version\":\"$node_version\""* && "${BASH_REMATCH[1]}" =~ $node_sum ]]; then
  node_sha256="${BASH_REMATCH[1]}"
else
  fail "deploy/pins.json pins no Node $node_version with its sha256, which .nvmrc asks for."
fi
unit="$(git -C "$checkout" show HEAD:deploy/bumbo.service)"

BUMBO_HOME=/home/bumbo
APP="$BUMBO_HOME/app"
RELEASE="$APP/releases/$name"
SECRETS="$BUMBO_HOME/.config/bumbo/secrets.env"
SETTINGS="$BUMBO_HOME/home/settings/bumbo.json"
UNIT="$BUMBO_HOME/.config/systemd/user/bumbo.service"
OPENCODE_CONFIG="$BUMBO_HOME/.config/opencode/opencode.jsonc"
BUMBO="$BUMBO_HOME/.local/bin/bumbo"
NODE_NAME="node-v$node_version-linux-x64"
NODE_BIN="$APP/runtime/$NODE_NAME/bin"
CHECK="$APP/state/selfcheck-$name.json"

TOKEN_PROMPT='Bot token (press Reset Token in the Discord developer portal first and paste the new one here only):'
# What `--ci` answers in Daniel's place. Neither is anyone's: Discord takes no such token.
CI_TOKEN='ci-fake-token'
CI_USER_ID='100000000000000000'
# What Bumbo says, in its journal, when its bot has not been invited yet.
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

as_bumbo() {
  local fn="$1"
  shift
  sudo -u bumbo -H -- bash -eu -o pipefail -c "$(declare -f "$fn")"$'\n'"$fn \"\$@\"" "$fn" "$@"
}

# Under sudo there is no user bus, so the manager of `bumbo`'s units is reached as a machine.
user_systemctl() {
  systemctl --user -M bumbo@ "$@"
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

# Fetches the Node of this version, and puts it in place only when it has the pinned sum.
bumbo_node() {
  local version="$1" name="$2" sha256="$3" runtime="$HOME/app/runtime"
  mkdir -p "$runtime"
  work="$(mktemp -d "$runtime/fetching-XXXXXX")"
  trap 'rm -rf "$work"' EXIT
  curl --fail --silent --show-error --location --max-time 600 \
    --output "$work/$name.tar.gz" "https://nodejs.org/dist/v$version/$name.tar.gz"
  echo "$sha256  $work/$name.tar.gz" | sha256sum --check --quiet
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

# Points `current` at the release, each link replaced by a rename, and makes the state directory.
bumbo_point() {
  local app="$HOME/app"
  ln -sfn "$app/releases/$1" "$app/current.new"
  mv -T "$app/current.new" "$app/current"
  mkdir -p "$HOME/.local/bin"
  ln -sfn "$app/current/bin/bumbo" "$HOME/.local/bin/bumbo.new"
  mv -T "$HOME/.local/bin/bumbo.new" "$HOME/.local/bin/bumbo"
  mkdir -p "$app/state"
  chmod 700 "$app/state"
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
  local changed=false waited=0
  if ! id -u bumbo >/dev/null 2>&1; then
    useradd -m -s /bin/bash bumbo
    changed=true
  fi
  [[ "$(getent passwd bumbo | cut -d: -f6)" == "$BUMBO_HOME" ]] ||
    fail "The user bumbo is there, but its home is not $BUMBO_HOME."
  [[ "$(getent passwd bumbo | cut -d: -f7)" == /bin/bash ]] ||
    fail 'The user bumbo is there, but its shell is not /bin/bash.'
  if [[ "$(stat -c %a "$BUMBO_HOME")" != 700 ]]; then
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
  step 1 'The user bumbo, its home at 700 and linger' "$(outcome "$changed")"
}

# Whether the first release tag is a later version than the second. No other name has a place in
# that order.
later() {
  local version='^v[0-9]+\.[0-9]+\.[0-9]+$'
  [[ "$1" =~ $version && "$2" =~ $version && "$1" != "$2" &&
    "$(printf '%s\n' "$1" "$2" | sort -V | tail -n 1)" == "$1" ]]
}

# Stops the install where step 2 may not move `current`, and reads into step_release's `current`
# what it names. An update moves it itself, so the install moves it neither under one nor back past
# one.
look_at_current() {
  local record="$APP/state/update.json"
  if [[ -f "$record" && "$(tr -d ' \n' <"$record")" == *'"state":"running"'* ]]; then
    fail "An update of Bumbo has not ended: $record names its tag, and \`sudo -iu bumbo $BUMBO update <tag>\` follows it to its end. Run this again after it."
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
    as_bumbo bumbo_node "$node_version" "$NODE_NAME" "$node_sha256"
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
    "$(stat -c %a "$APP/state" 2>/dev/null || true)" != 700 ]]; then
    as_bumbo bumbo_point "$name"
    changed=true
  fi
  step 2 "Node $node_version and the release $name" "$(outcome "$changed")"
}

# What Daniel is asked once: the answers a rerun finds written are not asked for again.
answers=()
step_answers() {
  local changed=false token='' user_id='' zone=''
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
  elif [[ "$(stat -c %a "$SECRETS")" != 600 ]]; then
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
  said="$(as_bumbo bumbo_home "$name" "$NODE_BIN" "${answers[@]}")"
  if [[ "$said" == written ]]; then changed=true; fi
  # OpenCode reads `update` in the user's own config only, never in a turn's.
  if ! holds "$OPENCODE_CONFIG" '{ "update": "disable" }'; then
    echo '{ "update": "disable" }' | as_bumbo bumbo_write .config/opencode/opencode.jsonc
    changed=true
  fi
  if ! holds "$UNIT" "$unit"; then
    echo "$unit" | as_bumbo bumbo_write .config/systemd/user/bumbo.service
    user_systemctl daemon-reload
    changed=true
  fi
  step 4 "The home, OpenCode's config and bumbo.service" "$(outcome "$changed")"
}

step_login() {
  local changed=false
  if "$ci"; then
    step 5 'The Claude login' 'skipped with --ci'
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
  state="$(user_systemctl is-active bumbo.service || true)"
  if [[ "$state" == active || "$state" == activating ]]; then
    user_systemctl stop bumbo.service
    stopped=true
  fi
  as_bumbo bumbo_write app/state/todo-import.md private <"$import"
  run_bumbo todo import "$APP/state/todo-import.md" || status=$?
  as_bumbo bumbo_remove app/state/todo-import.md
  if ((status != 0)); then
    # The import has said why. Step 7 is not reached, so the Bumbo stopped here is started here.
    if "$stopped"; then user_systemctl start bumbo.service; fi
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
  local started
  user_systemctl is-active --quiet bumbo.service || return 1
  started="$(user_systemctl show bumbo.service --timestamp=unix --property=ActiveEnterTimestamp --value)"
  started="${started#@}"
  [[ "$started" =~ ^[0-9]+$ && -e "$CHECK" && "$(stat -c %Y "$CHECK")" -ge "$started" ]] || return 1
  passed "$(as_bumbo bumbo_read "app/state/selfcheck-$name.json")"
}

step_start() {
  local changed=false since=0 deadline journal invited=false uid said
  uid="$(id -u bumbo)"
  if [[ "$(user_systemctl is-enabled bumbo.service 2>/dev/null || true)" != enabled ]]; then
    user_systemctl enable bumbo.service
    changed=true
  fi
  run_bumbo doctor ||
    fail 'bumbo doctor found the host not as the install leaves it: see its lines above.'
  if "$ci"; then
    step 7 'bumbo.service enabled, and bumbo doctor' "$(outcome "$changed")"
    return
  fi

  # Any other Bumbo is started again: an older release, one that never checked itself, and one
  # whose check failed, which this start gives another.
  if ! checked; then
    since="$(date +%s)"
    user_systemctl restart bumbo.service
    changed=true
  fi
  deadline=$((SECONDS + CHECK_WAIT_MINUTES * 60))
  until [[ -e "$CHECK" && "$(stat -c %Y "$CHECK")" -ge "$since" ]]; do
    if ((SECONDS >= deadline)); then
      fail "No self-check of $name after $CHECK_WAIT_MINUTES minutes: see sudo journalctl _UID=$uid"
    fi
    journal="$(journalctl "_UID=$uid" --since "@$since" --output cat --no-pager || true)"
    if ! "$invited" && [[ "$journal" == *"$NO_SERVER"* ]]; then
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
    fail "The self-check of $name did not pass: see it above, and sudo journalctl _UID=$uid"
  step 7 'bumbo.service enabled and started, and its self-check' "$(outcome "$changed")"
}

step_user
step_release
step_answers
step_home
step_login
step_import
step_start
