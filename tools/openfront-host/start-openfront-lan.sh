#!/usr/bin/env bash
set -euo pipefail

install_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
lan_ip="${1:?Missing agent LAN address}"
lobby_config="$(realpath -- "${2:?Missing lobby configuration file}")"
listen_port="${3:-9000}"
[[ "$lan_ip" =~ ^[0-9]{1,3}(\.[0-9]{1,3}){3}$ ]] || exit 1
[[ "$listen_port" =~ ^[1-9][0-9]{0,4}$ ]] && (( listen_port <= 65535 )) || exit 1

runtime_dir="$(mktemp -d /tmp/openfront-lan.XXXXXXXX)"
trap 'rm -rf -- "$runtime_dir"' EXIT
trap 'exit 143' TERM
socket="$runtime_dir/openfront.sock"
export TMPDIR="$runtime_dir"
export OPENFRONT_LOBBY_CONFIG="$lobby_config"
export PATH="$install_dir/runtime/node/bin:$PATH"
export GAME_ENV=dev DOMAIN=localhost GIT_COMMIT=DEV NUM_WORKERS=1
export VITE_HOST=lan SKIP_BROWSER_OPEN=true
export TURNSTILE_SITE_KEY=1x00000000000000000000AA
API_KEY="$(openssl rand -hex 32)"
ADMIN_BOT_API_KEY="$(openssl rand -hex 32)"
export API_KEY ADMIN_BOT_API_KEY
cd "$install_dir/runtime/openfront"

# Keep the master, worker and admin API private to the namespace.
unshare --user --map-root-user --net bash -e -c '
  ip link set lo up
  socat "UNIX-LISTEN:$1,fork,backlog=128" TCP4:127.0.0.1:9000 &
  node node_modules/vite/bin/vite.js --config vite.lan.config.mts &
  wait -n
' bash "$socket" &

socat "TCP4-LISTEN:$listen_port,bind=$lan_ip,reuseaddr,fork,backlog=128" "UNIX-CONNECT:$socket" &
wait -n
