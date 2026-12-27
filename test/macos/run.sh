#!/usr/bin/env bash
# Runs the whole Mac install, its service, its updates and its removal in a Linux container whose
# programs answer as Apple's manual pages say a Mac's do. Nothing of it runs on macOS.
#
#   test/macos/run.sh [<option of node's test runner>...]
#
# It is the one way the container is started, here and in CI, and it takes out what it made.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/../.."

name="bumbo-macos-$$"
parts=/Users/owner/bumbo/test/macos/whole-install.ts
node=/opt/stand-in/node/bin/node
work="$(mktemp -d)"

clean_up() {
  docker rm --force --volumes "$name-first" "$name-second" >/dev/null 2>&1 || true
  docker image rm "$name" >/dev/null 2>&1 || true
  rm -rf "$work"
}
trap clean_up EXIT

# The files as they are in this directory, committed or not, and nothing that git ignores.
git ls-files -z --cached --others --exclude-standard \
  | while IFS= read -r -d '' file; do [[ ! -e "$file" && ! -L "$file" ]] || printf '%s\0' "$file"; done \
  | tar --create --null --files-from=- \
  | docker build --quiet --tag "$name" --file test/macos/Dockerfile - >/dev/null

# mac <container> mac|home [<option>...]: runs the parts for that container, each on its own host.
mac() {
  local container="$1" part="$2"
  shift 2
  docker run --detach --name "$container" "$name" >/dev/null
  if [[ "$part" == home ]]; then docker cp --quiet "$work/home.tar.gz" "$container:/home.tar.gz"; fi
  if ! docker exec --env "BUMBO_PART=$part" "$container" "$node" "$@" "$parts"; then
    echo "--- what launchd said, and the end of the service's logs"
    docker logs "$container" 2>&1 | tail -n 40
    docker exec "$container" /bin/sh -c 'tail -n 40 /Library/Logs/Bumbo/*.log' || true
    return 1
  fi
}

mac "$name-first" mac "$@"
docker cp --quiet "$name-first:/home.tar.gz" "$work/home.tar.gz"
docker rm --force --volumes "$name-first" >/dev/null
mac "$name-second" home "$@"
