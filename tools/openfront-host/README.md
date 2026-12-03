# OpenFront dedicated server package

Build the dedicated-server ZIP on Linux x86-64:

```bash
mkdir -p /path/to/output
bash tools/openfront-host/package.sh /path/to/output
```

The archive includes the stock OpenFront release, its locked Node dependencies,
the Node runtime, and the LAN hosting files. It requires no Internet access or
manual OpenFront install on the agent. The agent host needs Linux x86-64 with
glibc, Bash, GNU tar and coreutils, `unshare` (unprivileged user and network
namespaces enabled), `ip`, `socat`, and OpenSSL.

Upload `OpenFront-Server-Linux-x64.zip` to the **dedicated server** in LanNexus.
Its Blockly Install workspace extracts the archive and runs the bundled
installer. To move it, stop the server, change the assigned agent, then use
**Install** and **Start** on the new agent. The Electron client resolves the
running server through LanNexus.

The LanNexus server runs the stock OpenFront checkout. Its Play workspace writes
the saved **Server Config** into the agent's install directory in this order:
map, mode, minimum players, maximum players, bots, countdown seconds. Save
changes and restart the server in LanNexus to apply them.

The bundled launcher starts Vite using `vite.lan.config.mts` and keeps
OpenFront's master and worker ports private. It uses dev mode, one worker, and
`GAME_HOST=localhost` on the backend: stock OpenFront skips its public queues
while waiting for registry approval. The Vite config opens one game through
OpenFront's admin API and accepts OpenFront's result submission on loopback.
It does not store replays. After the result arrives, the home URL stops
offering the finished match. If the worker has not removed it within the
12-second results grace, the launcher recycles the backend before opening
the next lobby.

Players can join from the Electron client or the same LAN URL in a browser.
At the configured minimum, the server starts the countdown. A full lobby may
start earlier. Players arriving during a match join as spectators. **Exit**
returns to the same address and automatically joins the next lobby once it
is ready.
