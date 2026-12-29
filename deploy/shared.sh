# shellcheck shell=bash
# shellcheck disable=SC2154 # The scripts that source this set `checkout`, `HOST_FILE` and `APP`.
#
# What `deploy/install.sh` and `deploy/uninstall.sh` both hold. Each sources it once it knows its
# `checkout`. Like them it names no system and no door, and keeps to bash 3.2.

fail() {
  echo "$1" >&2
  exit 1
}

# Prints where this system's own file is, or would be. It runs before that file has said where
# programs are looked for, so it looks only where a system keeps its own.
host_file() {
  local PATH=/usr/bin:/bin
  echo "$checkout/deploy/host/$(uname -s | tr '[:upper:]' '[:lower:]').sh"
}

need_host() {
  [[ -f "$HOST_FILE" ]] ||
    fail "Bumbo does not install on this host: deploy/host/ has no file for $(uname -s)."
}

# Whether an update is recorded as one that has not ended.
updating() {
  local record="$APP/state/update.json"
  [[ -f "$record" && "$(tr -d ' \n' <"$record")" == *'"state":"running"'* ]]
}
