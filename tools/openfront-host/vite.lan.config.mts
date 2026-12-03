import { spawn, type ChildProcess } from "node:child_process";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { createConnection } from "node:net";
import { setTimeout as delay } from "node:timers/promises";
import { GameMapType } from "./packages/engine-api/src/game/Maps.gen";
import upstream from "./vite.config";
import type { ConfigEnv, Plugin } from "vite";

const resultsGraceMs = 12_000;

function lobbySettings() {
  const file = process.env.OPENFRONT_LOBBY_CONFIG;
  if (!file) throw new Error("Missing OpenFront lobby config file");
  const [gameMap, gameMode, minimum, maximum, botCount, countdown, ...extra] =
    readFileSync(file, "utf8").trimEnd().split(/\r?\n/);

  function integer(value: string | undefined, name: string, min: number, max: number) {
    const number = Number(value);
    if (!value || !/^[0-9]+$/.test(value) || !Number.isInteger(number) || number < min || number > max) {
      throw new Error(`${name} must be a whole number between ${min} and ${max}`);
    }
    return number;
  }

  if (extra.length || !Object.values(GameMapType).some((map) => map === gameMap)) {
    throw new Error("Select a supported OpenFront map");
  }
  if (gameMode !== "Free For All" && gameMode !== "Team") {
    throw new Error("Select Free For All or Two Teams");
  }
  const maxPlayers = integer(maximum, "Max Players", 2, 500);
  return {
    minPlayers: integer(minimum, "Minimum Players", 2, maxPlayers),
    config: {
      gameMap,
      gameMode,
      ...(gameMode === "Team" ? { playerTeams: 2 } : {}),
      maxPlayers,
      bots: integer(botCount, "Bots", 0, 400),
      startDelay: integer(countdown, "Countdown Seconds", 0, 600),
    },
  };
}

function singleLobby(settings: ReturnType<typeof lobbySettings>): Plugin {
  let gameId: string | undefined;
  let inProgress = false;
  let creationFailed = false;
  let resultsUntil: number | undefined;
  let stopped = false;
  let backend: { process: ChildProcess; exited: Promise<void> } | undefined;
  const master = "http://127.0.0.1:3000";
  const worker = "http://127.0.0.1:3001";
  const key = process.env.ADMIN_BOT_API_KEY;
  const archiveKey = process.env.API_KEY;
  if (!key || !archiveKey) throw new Error("Missing OpenFront hosting keys");

  // OpenFront sends its result even when clients are still on the score
  // screen. Accept that notification on loopback without storing the replay.
  const results = createServer((req, res) => {
    const archivedId = req.url?.match(/^\/game\/([A-Za-z0-9]{8,10})$/)?.[1];
    if (req.method !== "POST" || !archivedId) {
      res.writeHead(404).end();
      return;
    }
    if (req.headers["x-api-key"] !== archiveKey) {
      res.writeHead(403).end();
      return;
    }
    req.once("end", () => {
      if (archivedId === gameId && resultsUntil === undefined) {
        resultsUntil = Date.now() + resultsGraceMs;
        console.log(`OpenFront LAN round ${archivedId} finished; next lobby queued`);
      }
      res.writeHead(204).end();
    });
    req.resume();
  });

  function startBackend() {
    const child = spawn(process.execPath, ["--import", "tsx", "src/server/Server.ts"], {
      env: { ...process.env, GAME_HOST: "localhost" },
      stdio: "inherit",
    });
    const exited = new Promise<void>((resolve) => {
      const done = () => {
        if (!stopped && backend?.process === child) {
          console.error("OpenFront backend exited unexpectedly");
          process.exit(1);
        }
        resolve();
      };
      child.once("exit", done);
      child.once("error", (error) => {
        console.error(error);
        done();
      });
    });
    backend = { process: child, exited };
  }

  function portOpen(port: number) {
    return new Promise<boolean>((resolve) => {
      const socket = createConnection({ host: "127.0.0.1", port });
      const done = (open: boolean) => {
        socket.destroy();
        resolve(open);
      };
      socket.once("connect", () => done(true));
      socket.once("error", () => done(false));
      socket.setTimeout(250, () => done(true));
    });
  }

  async function rotateBackend() {
    const previous = backend;
    backend = undefined;
    previous?.process.kill();
    const exited = await Promise.race([
      previous?.exited.then(() => true) ?? true,
      delay(5000, false, { ref: false }),
    ]);
    const deadline = Date.now() + 3000;
    while (exited && Date.now() < deadline) {
      const ports = await Promise.all([portOpen(3000), portOpen(3001)]);
      if (ports.every((open) => !open)) {
        gameId = undefined;
        inProgress = false;
        resultsUntil = undefined;
        if (!stopped) startBackend();
        return;
      }
      await delay(100);
    }
    // Never host the next game alongside a backend that failed to stop.
    console.error("OpenFront backend did not release its ports after the match");
    process.exit(1);
  }

  const admin = (path: string, body: object) => fetch(`${worker}/api/adminbot/${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-admin-bot-key": key },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(5000),
  });

  async function updateLobby() {
    if (!gameId) {
      if (creationFailed) return;
      const health = await fetch(`${master}/api/health`, { signal: AbortSignal.timeout(1000) })
        .catch(() => null);
      if (!health?.ok) return;
      // If the response is lost, the worker may have created the game.
      // Never issue a second create until a fresh OpenFront process is started.
      creationFailed = true;
      const response = await admin("create_game", settings.config);
      if (!response.ok) throw new Error(`OpenFront rejected lobby config: ${await response.text()}`);
      const created = await response.json();
      if (typeof created.gameID !== "string" || !/^[a-zA-Z0-9]{8,10}$/.test(created.gameID)) {
        throw new Error("OpenFront did not return a valid lobby ID");
      }
      gameId = created.gameID;
      inProgress = false;
      resultsUntil = undefined;
      creationFailed = false;
      console.log(`OpenFront LAN lobby ${gameId} opened on ${settings.config.gameMap}`);
      return;
    }

    const response = await fetch(`${worker}/api/game/${gameId}`, { signal: AbortSignal.timeout(2000) });
    if (response.status === 404) {
      gameId = undefined;
      inProgress = false;
      resultsUntil = undefined;
      return;
    }
    if (resultsUntil !== undefined) {
      if (Date.now() >= resultsUntil) await rotateBackend();
      return;
    }
    if (!response.ok) return;
    const game = await response.json();
    if (typeof game.startsAt === "number" && game.startsAt <= Date.now()) inProgress = true;
    const seated = Array.isArray(game.clients)
      ? game.clients.filter((client: { spectator?: boolean }) => !client.spectator).length
      : 0;
    if (seated >= settings.config.maxPlayers) inProgress = true;
    if (inProgress || game.startsAt != null || seated < settings.minPlayers) return;

    const start = await admin(`game/${gameId}/intent`, { type: "toggle_game_start_timer" });
    if (!start.ok && start.status !== 404 && start.status !== 409) {
      throw new Error(`OpenFront refused to start the lobby: ${start.status}`);
    }
    await start.body?.cancel();
  }

  return {
    name: "lannexus-single-openfront-lobby",
    enforce: "pre",
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        let url: URL;
        let pathname: string;
        try {
          url = new URL(req.url ?? "/", "http://localhost");
          pathname = decodeURIComponent(url.pathname)
            .replace(/\/+/g, "/");
        } catch {
          res.writeHead(400).end();
          return;
        }
        // Players can join over WebSocket but cannot create a separate game.
        if (!["GET", "HEAD"].includes(req.method ?? "") || /\/api\/adminbot(?:\/|$)/i.test(pathname)) {
          res.writeHead(405).end();
          return;
        }
        if (pathname === "/api/health" && !gameId) {
          res.writeHead(503, { "Content-Type": "application/json" }).end('{"status":"starting"}');
          return;
        }
        if (pathname !== "/" || !req.headers.accept?.includes("text/html")) return next();

        // Exit Game navigates home. The result can still be in flight, so
        // remember which round the visitor just left across page refreshes.
        const referrer = req.headers.referer && URL.canParse(req.headers.referer)
          ? new URL(req.headers.referer) : undefined;
        if (gameId && inProgress && !url.searchParams.has("after") &&
            referrer?.host === req.headers.host && referrer?.pathname === `/w0/game/${gameId}`) {
          res.writeHead(302, { Location: `/?after=${gameId}`, "Cache-Control": "no-store" }).end();
          return;
        }
        const waitingForNext = gameId !== undefined && url.searchParams.get("after") === gameId;
        if (gameId && resultsUntil === undefined && !waitingForNext) {
          const mode = inProgress ? "spectate" : "lobby";
          res.writeHead(302, { Location: `/w0/game/${gameId}?${mode}`, "Cache-Control": "no-store" }).end();
          return;
        }
        const message = resultsUntil !== undefined ? "The round has ended. Opening the next lobby."
          : waitingForNext ? "Waiting for the next round."
          : creationFailed ? "The LAN lobby could not be created. Check the server log."
            : "The LAN lobby is opening.";
        res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" })
          .end(`<!doctype html><html><meta charset="utf-8"><meta http-equiv="refresh" content="3"><title>OpenFront LAN</title><h1>OpenFront LAN</h1><p>${message}</p></html>`);
      });

      let timer: ReturnType<typeof setTimeout>;
      async function tick() {
        try {
          await updateLobby();
        } catch (error) {
          console.error("OpenFront LAN lobby:", error);
        } finally {
          if (!stopped) timer = setTimeout(tick, 1000).unref();
        }
      }
      server.httpServer?.once("listening", () => {
        results.listen(8787, "127.0.0.1", () => {
          startBackend();
          void tick();
        });
      });
      server.httpServer?.once("close", () => {
        stopped = true;
        clearTimeout(timer);
        results.close();
        backend?.process.kill();
      });
    },
  };
}

export default async function (env: ConfigEnv) {
  const config = await upstream(env);
  return { ...config, plugins: [singleLobby(lobbySettings()), ...(config.plugins ?? [])] };
}
