export function serverJoinUrl(
  server: { id: number; gameId: string; status: string } | null,
  routeId: number | null,
  launcherServerId: string | null,
  authenticated: boolean,
): string | null {
  if (!authenticated || !server || !Number.isSafeInteger(server.id) || server.id <= 0
      || server.id !== routeId || server.status !== 'running' || !server.gameId
      || !launcherServerId || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(launcherServerId)) return null;
  return `lannexus://join?${new URLSearchParams({ game: server.gameId, server: launcherServerId, gameServer: String(server.id) })}`;
}