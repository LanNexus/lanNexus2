#!/usr/bin/env bash
set -euo pipefail

version=45.6.0
source_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
output_dir="$(realpath -- "${1:?Usage: bash package.sh OUTPUT_DIRECTORY}")"
work="$(mktemp -d "$output_dir/openfront-build.XXXXXXXX")"
trap 'rm -rf -- "$work"' EXIT

release="https://github.com/electron/electron/releases/download/v$version"
curl -fsSL --retry 2 "$release/SHASUMS256.txt" -o "$work/SHASUMS256.txt"

for platform in linux win32; do
  target="$platform-x64"
  zip="electron-v$version-$target.zip"
  curl -fsSL --retry 2 "$release/$zip" -o "$work/$zip"
  (cd "$work" && grep -F " *$zip" SHASUMS256.txt | sha256sum --check -)
  destination="$work/client/$target"
  mkdir -p "$destination"
  unzip -q "$work/$zip" -d "$destination"
  rm -f -- "$destination/resources/default_app.asar"
  mkdir -p "$destination/resources/app"
  cp "$source_dir/app/package.json" "$source_dir/app/main.cjs" "$source_dir/app/preload.cjs" "$destination/resources/app/"
done

mv -- "$work/client/linux-x64/electron" "$work/client/linux-x64/openfront"
mv -- "$work/client/win32-x64/electron.exe" "$work/client/win32-x64/OpenFront.exe"
bsdtar -a -cf "$work/OpenFront-Client.zip" -C "$work/client" linux-x64 win32-x64
mv -- "$work/OpenFront-Client.zip" "$output_dir/OpenFront-Client.zip"
