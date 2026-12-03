# OpenFront LAN client

This Electron app opens the existing OpenFront server. The game and lobbies
run in stock OpenFront; the wrapper loads the address supplied by LanNexus.

Build the x64 Linux and Windows archive on Linux with Bash, curl, sha256sum,
unzip, and bsdtar:

```bash
mkdir -p /path/to/output
bash tools/openfront-client/package.sh /path/to/output
```

Attach the resulting `OpenFront-Client.zip` to the **OpenFront game** in
LanNexus. The saved Install and Play workspaces are editable in Blockly.
Play passes the LanNexus URL (`--controller`), the game ID (`--game-id`), and
the player name (`--username`). In Blockly, use a literal launch argument
that joins `--username=` with the `username` block so names containing spaces
stay in one argument. The wrapper writes the name to OpenFront's local
storage before startup. If no usable name is passed, OpenFront uses its own
saved or generated name.
The wrapper looks up the one running OpenFront server and waits for its HTTP
health check. Moving the server between agents on the same controller does
not require changing the Play workspace. Reinstall the client once to update
an older wrapper that only supports `--server`.

Use **Game > Copy Lobby Link** from a private lobby to share its LAN URL.
For listed lobbies, use **Join Lobby > Open Lobbies**. The native menu can
copy the URL even on HTTP, where the page's own clipboard button may be
unavailable.
