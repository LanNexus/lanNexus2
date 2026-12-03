const { app, BrowserWindow, clipboard, dialog, Menu } = require("electron");
const { isIP } = require("node:net");
const { join } = require("node:path");
const { setTimeout: delay } = require("node:timers/promises");

function argument(name) {
  const prefix = `--${name}=`;
  const matches = process.argv.filter((arg) => arg.startsWith(prefix));
  if (matches.length > 1) throw new Error(`Expected at most one --${name} argument.`);
  return matches[0]?.slice(prefix.length);
}

function httpOrigin(value) {
  const address = new URL(value);
  if (
    !["http:", "https:"].includes(address.protocol) ||
    address.username || address.password || address.pathname !== "/" ||
    address.search || address.hash
  ) {
    throw new Error("The server address must be an HTTP or HTTPS origin.");
  }
  return address.origin;
}

async function resolveServerOrigin() {
  const controller = argument("controller");
  const gameId = argument("game-id");
  if (!controller && !gameId) {
    const server = argument("server");
    if (!server) throw new Error("Open OpenFront from LanNexus or pass --server=http://host:port.");
    return httpOrigin(server);
  }
  if (!controller || !gameId || !/^[A-Za-z0-9_-]{1,64}$/.test(gameId)) {
    throw new Error("The LanNexus controller or game ID is missing or invalid.");
  }

  const url = new URL("/api/v1/servers", httpOrigin(controller));
  url.search = new URLSearchParams({ gameId, status: "running", perPage: "100" }).toString();
  const response = await fetch(url, {
    redirect: "error",
    signal: AbortSignal.timeout(5000),
  });
  if (!response.ok) throw new Error(`LanNexus server lookup returned HTTP ${response.status}.`);
  const { items } = await response.json();
  if (!Array.isArray(items)) throw new Error("LanNexus returned an invalid server list.");
  const running = items.filter((server) =>
    server?.gameId === gameId && server.status === "running" && server.agentStatus === "online");
  if (running.length !== 1) {
    throw new Error(running.length === 0
      ? "Start the OpenFront dedicated server in LanNexus, then press Play again."
      : "More than one OpenFront server is running. Leave only the intended server running.");
  }
  const { agentIp, serverPort } = running[0];
  const version = typeof agentIp === "string" ? isIP(agentIp) : 0;
  if (!version || !Number.isInteger(serverPort) || serverPort < 1 || serverPort > 65535) {
    throw new Error("LanNexus did not provide a valid OpenFront server address.");
  }
  return httpOrigin(`http://${version === 6 ? `[${agentIp}]` : agentIp}:${serverPort}`);
}

function isServerUrl(value, origin) {
  try {
    const url = new URL(value);
    return ["http:", "https:"].includes(url.protocol) && url.origin === origin;
  } catch {
    return false;
  }
}

function isLocalRequest(value, origin) {
  const url = new URL(value);
  if (["blob:", "data:", "about:"].includes(url.protocol)) return true;
  if (url.protocol === "ws:") return `http://${url.host}` === origin;
  if (url.protocol === "wss:") return `https://${url.host}` === origin;
  return isServerUrl(value, origin);
}

async function waitForServer(origin) {
  const deadline = Date.now() + 15_000;
  do {
    const ready = await fetch(`${origin}/api/health`, {
      redirect: "error",
      signal: AbortSignal.timeout(1_000),
    }).then(async (response) => response.ok && (await response.json()).status === "ok")
      .catch(() => false);
    if (ready) return;
    await delay(500);
  } while (Date.now() < deadline);

  throw new Error(`Could not reach OpenFront at ${origin}.`);
}

async function connect(window, origin) {
  while (!window.isDestroyed()) {
    try {
      await waitForServer(origin);
      if (!window.isDestroyed()) await window.loadURL(origin);
      return;
    } catch (error) {
      if (window.isDestroyed()) return;
      window.show();
      const choice = await dialog.showMessageBox(window, {
        type: "error",
        title: "OpenFront LAN",
        message: "Unable to connect to OpenFront",
        detail: error.message,
        buttons: ["Retry", "Close"],
        cancelId: 1,
      });
      if (choice.response !== 0) {
        window.close();
        return;
      }
    }
  }
}

app.whenReady().then(async () => {
  const origin = await resolveServerOrigin();
  // Match the display-name characters and 3–20 character limit in OpenFront 0.36.12.
  const username = argument("username")
    ?.replace(/[^ a-zA-Z0-9_.À-ÖØ-öø-ÿ]+/gu, " ").trim().slice(0, 20).trimEnd();
  const window = new BrowserWindow({
    title: "OpenFront LAN",
    width: 1280,
    height: 800,
    show: false,
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      ...(username?.length >= 3 && {
        preload: join(__dirname, "preload.cjs"),
        additionalArguments: [`--openfront-origin=${origin}`, `--openfront-username=${username}`],
      }),
    },
  });

  const contents = window.webContents;
  contents.session.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  contents.session.setPermissionCheckHandler(() => false);
  contents.session.webRequest.onBeforeRequest({ urls: ["<all_urls>"] }, (request, callback) => {
    callback({ cancel: !isLocalRequest(request.url, origin) });
  });
  contents.setWindowOpenHandler(() => ({ action: "deny" }));
  for (const event of ["will-navigate", "will-redirect", "will-frame-navigate"]) {
    contents.on(event, (navigation) => {
      if (!isServerUrl(navigation.url, origin)) navigation.preventDefault();
    });
  }

  Menu.setApplicationMenu(Menu.buildFromTemplate([
    {
      label: "Game",
      submenu: [
        {
          label: "Copy Lobby Link",
          accelerator: "CmdOrCtrl+Shift+C",
          click: () => {
            const current = contents.getURL();
            if (isServerUrl(current, origin) && /^\/(?:w\d+\/)?game\//.test(new URL(current).pathname)) {
              clipboard.writeText(current);
            }
          },
        },
        { type: "separator" },
        { role: "quit" },
      ],
    },
    { role: "editMenu" },
    { label: "View", submenu: [{ role: "reload" }, { role: "togglefullscreen" }] },
  ]));
  window.once("ready-to-show", () => window.show());
  await connect(window, origin);
}).catch((error) => {
  dialog.showErrorBox("OpenFront LAN", error.message);
  app.quit();
});

app.on("window-all-closed", () => app.quit());
