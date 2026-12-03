#!/usr/bin/env bash
set -euo pipefail

[[ "$(uname -s -m)" == "Linux x86_64" ]] || {
  echo 'Build this archive on Linux x86-64 with glibc.' >&2
  exit 1
}
openfront=0.36.12
node_version=24.15.0
npm_version=12.1.0
source_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
output_dir="$(realpath -- "${1:?Usage: bash package.sh OUTPUT_DIRECTORY}")"
work="$(mktemp -d "$output_dir/openfront-server-build.XXXXXXXX")"
trap 'rm -rf -- "$work"' EXIT

download() {
  local url="$1" file="$2" checksum="$3"
  curl -fsSL --retry 2 "$url" -o "$work/$file"
  (cd "$work" && sha256sum --check <<< "$checksum  $file")
}

download "https://codeload.github.com/openfrontio/OpenFrontIO/tar.gz/refs/tags/v$openfront" source.tar.gz \
  463e1247aa809e0d94ae894c3875d3a8ff04a4a8ad8074528ec98d7fe5cc2bd8
download "https://registry.npmjs.org/node-linux-x64/-/node-linux-x64-$node_version.tgz" node.tgz \
  f978dc4ad24fe49855eb5c0e228ffed868c93d360e8fa6ea27fc591bc13e757a
download "https://registry.npmjs.org/npm/-/npm-$npm_version.tgz" npm.tgz \
  f08e674e31eb99931df2297aa55c274bf9bebd90679dad57fdbe9683907a3325

mkdir -p "$work/runtime/openfront" "$work/runtime/node" "$work/npm" "$work/server"
tar -xzf "$work/source.tar.gz" --strip-components=1 -C "$work/runtime/openfront"
tar -xzf "$work/node.tgz" --strip-components=1 -C "$work/runtime/node"
tar -xzf "$work/npm.tgz" --strip-components=1 -C "$work/npm"
(
  cd "$work/runtime/openfront"
  PATH="$work/runtime/node/bin:$PATH" node "$work/npm/bin/npm-cli.js" ci --ignore-scripts
)
cp "$source_dir/vite.lan.config.mts" "$work/runtime/openfront/"
tar -czf "$work/server/openfront-runtime.tar.gz" -C "$work/runtime" openfront node
cp "$source_dir/install-openfront-lan.sh" "$source_dir/start-openfront-lan.sh" "$work/server/"
bsdtar --format zip --options zip:compression=store -cf "$work/OpenFront-Server-Linux-x64.zip" \
  -C "$work/server" install-openfront-lan.sh start-openfront-lan.sh openfront-runtime.tar.gz
mv -- "$work/OpenFront-Server-Linux-x64.zip" "$output_dir/"
