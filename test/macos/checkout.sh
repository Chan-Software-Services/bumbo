#!/bin/sh
# Makes a repository of the files that were copied in, as `owner`: a commit whose pins hold the sum
# of the Mac's Node that this container has, and a tag for each made-up release that it is updated to.
set -eu

if [ "$(id -u)" = 0 ]; then
  exec sudo -u owner -H /bin/sh "$0"
fi
cd /Users/owner/bumbo
git config --global user.name owner
git config --global user.email owner@example.com
git config --global init.defaultBranch main
git config --global advice.detachedHead false

archive="$(ls /opt/stand-in/archives/*.tar.gz)"
sum="$(sha256sum "$archive" | cut -d ' ' -f 1)"
sed -i "/\"node\"/,/}/ s/\"sha256-darwin-arm64\": \"[0-9a-f]*\"/\"sha256-darwin-arm64\": \"$sum\"/" \
  deploy/pins.json
grep -q "$sum" deploy/pins.json
git init --quiet
git add --all
git commit --quiet --message 'The release that is installed'
git tag v98.0.0

# made_up <tag> <whether its self-check passes>
made_up() {
  git checkout --quiet --detach main
  sed -i 's/^if (import.meta.main) .*/if (import.meta.main) {\
  const { madeUp } = await import("..\/..\/test\/macos\/made-up.ts");\
  process.exitCode = await main(process.argv.slice(2), madeUp('"$2"'));\
}/' src/cli/main.ts
  grep -q "madeUp($2)" src/cli/main.ts
  git commit --quiet --all --message "A made-up release: madeUp($2)"
  git tag "$1"
}
made_up v99.0.0 true
made_up v99.0.1 false
made_up v99.0.2 true
git checkout --quiet main
