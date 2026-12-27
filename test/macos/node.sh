#!/bin/sh
# Gets the pinned Node for Linux, and packs it under the name of the Mac's, behind a wrapper that has
# it say it runs on a Mac.
set -eu

pins=/opt/stand-in/pins.json
version="$(perl -MJSON::PP -0777 -e 'print decode_json(<STDIN>)->{node}{version}' <"$pins")"
sum="$(perl -MJSON::PP -0777 -e 'print decode_json(<STDIN>)->{node}{sha256}' <"$pins")"

cd /opt/stand-in
curl --fail --silent --show-error --location --retry 5 --output node.tar.gz \
  "https://nodejs.org/dist/v$version/node-v$version-linux-x64.tar.gz"
echo "$sum  node.tar.gz" | sha256sum -c
mkdir node archives
tar -xzf node.tar.gz --strip-components=1 -C node
rm node.tar.gz

name="node-v$version-darwin-arm64"
cp -a node "$name"
cat >"$name/bin/node" <<'EOF'
#!/bin/sh
BUMBO_STAND_IN_NODE="$0" exec /opt/stand-in/node/bin/node --require /opt/stand-in/as-mac.cjs "$@"
EOF
tar -czf "archives/$name.tar.gz" "$name"
rm -r "$name"
