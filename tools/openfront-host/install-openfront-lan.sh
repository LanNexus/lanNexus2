#!/usr/bin/env bash
set -euo pipefail

cd -- "$(dirname -- "${BASH_SOURCE[0]}")"
[[ "$(uname -s -m)" == "Linux x86_64" ]] || {
  echo 'OpenFront requires a Linux x86-64 agent.' >&2
  exit 1
}
for program in tar sha256sum unshare ip socat openssl; do
  command -v "$program" >/dev/null || { echo "OpenFront requires $program." >&2; exit 1; }
done
unshare --user --map-root-user --net ip link set lo up

payload=openfront-runtime.tar.gz
checksum="$(sha256sum "$payload")"
if [[ -d runtime ]]; then
  [[ -f runtime/.payload-checksum && "$(cat runtime/.payload-checksum)" == "$checksum" ]] || {
    echo 'An older OpenFront runtime is installed. Use Reinstall.' >&2
    exit 1
  }
else
  stage="$(mktemp -d .openfront-install.XXXXXXXX)"
  trap 'rm -rf -- "$stage"' EXIT
  tar --no-same-owner -xzf "$payload" -C "$stage"
  "$stage/node/bin/node" --version
  test -f "$stage/openfront/vite.lan.config.mts"
  test -f "$stage/openfront/node_modules/vite/bin/vite.js"
  test -f "$stage/openfront/node_modules/tsx/dist/cli.mjs"
  printf '%s\n' "$checksum" > "$stage/.payload-checksum"
  mv -T -- "$stage" runtime
fi
echo 'OpenFront runtime installed from the LanNexus server archive.'
