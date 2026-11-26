#!/usr/bin/env bash
# Smoke test: agent liveness sweep marks a silently-absent agent offline.
# 1. Start server with a tiny AGENT_HEARTBEAT_TIMEOUT_MS on a temp DB.
# 2. Register an agent and connect it over /ws/agent -> status online.
# 3. SIGKILL the server (no close events processed; DB stays 'online').
# 4. Restart the server; agent never reconnects.
# 5. After the timeout, the sweep must mark the agent offline.
set -u
cd /home/sam/projects/lanNexus2/server

DB=/tmp/opencode/liveness-smoke.db
PORT=3199
mkdir -p /tmp/opencode
rm -f "$DB" "$DB-wal" "$DB-shm"
SRV_PID=""
cleanup() {
  [ -n "$SRV_PID" ] && kill -9 "$SRV_PID" 2>/dev/null
  rm -f "$DB" "$DB-wal" "$DB-shm"
}
trap cleanup EXIT

start_server() {
  AGENT_HEARTBEAT_TIMEOUT_MS=2000 PORT=$PORT DATABASE_PATH=$DB bun run src/server.ts >/tmp/opencode/liveness-smoke-server.log 2>&1 &
  SRV_PID=$!
  for _ in $(seq 1 40); do
    curl -sf "http://localhost:$PORT/health" >/dev/null 2>&1 && return 0
    sleep 0.25
  done
  echo "FAIL: server did not start"; exit 1
}

query_status() {
  bun -e 'import { Database } from "bun:sqlite";
const db = new Database(process.argv[1]);
const row = db.query("SELECT status FROM agents WHERE name = ?").get("smoke-agent") as { status: string } | null;
console.log(row?.status ?? "missing");' "$DB"
}

echo "== phase 1: start server (timeout 2000ms, sweep every 500ms)"
start_server

echo "== phase 2: register agent and connect"
RESP=$(curl -sf -X POST "http://localhost:$PORT/api/v1/agents/register" \
  -H 'content-type: application/json' \
  -d '{"name":"smoke-agent","os":"linux"}') || { echo "FAIL: register"; exit 1; }
TOKEN=$(printf '%s' "$RESP" | bun -e 'const d = await Bun.stdin.json(); console.log(d.token ?? d.agent?.token ?? "");')
[ -n "$TOKEN" ] || { echo "FAIL: no token in $RESP"; exit 1; }

bun -e 'const ws = new WebSocket("ws://localhost:'"$PORT"'/ws/agent", { headers: { authorization: "Bearer " + process.argv[1] } });
const t = setTimeout(() => { console.log("FAIL: no agent:hello"); process.exit(1); }, 5000);
ws.onmessage = (e) => {
  const msg = JSON.parse(String(e.data));
  if (msg.type === "agent:hello") { clearTimeout(t); console.log("connected, agentId:", msg.payload.agentId); process.exit(0); }
};
ws.onerror = () => { console.log("FAIL: ws error"); process.exit(1); };' "$TOKEN" || exit 1

bun -e 'const ws = new WebSocket("ws://localhost:'"$PORT"'/ws/agent", { headers: { authorization: "Bearer " + process.argv[1] } });
ws.onopen = () => console.log("holder connected");
ws.onclose = () => process.exit(0);
ws.onerror = () => process.exit(0);
setInterval(() => {}, 1000);' "$TOKEN" &
HOLDER=$!
sleep 1.5
STATUS=$(query_status)
echo "status while connected: $STATUS"
[ "$STATUS" = "online" ] || { echo "FAIL: expected online"; exit 1; }

echo "== phase 3: SIGKILL server (agent left online in DB, no close events)"
kill -9 "$SRV_PID"; SRV_PID=""
wait "$HOLDER" 2>/dev/null

echo "== phase 4: restart server, agent never reconnects"
start_server

echo "== phase 5: wait for the sweep (timeout 2000ms + cadence 500ms + margin)"
sleep 4
STATUS=$(query_status)
echo "status after silence: $STATUS"
[ "$STATUS" = "offline" ] || { echo "FAIL: expected offline, got $STATUS"; exit 1; }

echo "PASS: agent auto-marked offline after 2000ms of silence"
