import { api } from './axios';
import { downloadAttachment } from './download';

export type GamePlatform = 'steam' | 'archive';

export interface Game {
  id: string;
  steamGridDbId: string | null;
  steamAppId: string | null;
  rawgId: string | null;
  igdbId: string | null;
  name: string;
  description: string | null;
  icon: string | null;
  logo: string | null;
  headerImage: string | null;
  imageCard: string | null;
  heroImage: string | null;
  type: string;
  /** Response-only classification before compatibility serialization of type. */
  storedType?: string;
  platform: GamePlatform;
  status: string;
  needsKey: boolean;
  executable: string | null;
  executables: string[];
  archive: string | null;
  // Set when this game was imported from a remote repository
  sourceRepoId: number | null;
  sourceGameId: string | null;
  sourceRepoGeneration: string | null;
  sourceRevision: number | null;
  sourceRevisionDigest: string | null;
  gamedigType: string | null;
  queryPort: number | null;
  // Run scripts — JavaScript source executed by the Agent
  install: string | null;
  uninstall: string | null;
  prePlay: string | null;
  play: string | null;
  join: string | null;
  playCommand?: string | null;
  joinCommand?: string | null;
  stop: string | null;
  query: string | null;
  // Blockly workspace JSON for visual editing
  installBlockly: Record<string, unknown> | null;
  uninstallBlockly: Record<string, unknown> | null;
  prePlayBlockly: Record<string, unknown> | null;
  playBlockly: Record<string, unknown> | null;
  joinBlockly: Record<string, unknown> | null;
  stopBlockly: Record<string, unknown> | null;
  queryBlockly: Record<string, unknown> | null;
  createdAt: string;
  updatedAt: string;
}

// Game finder types (RAWG + SteamGridDB)
export interface FinderGame {
  externalId: string;
  name: string;
  description: string | null;
  genres: string[];
  platforms: string[];
  releaseDate: string | null;
  rating: number | null;
  thumbnail: string | null;
  provider: string;
  rawgId?: string | null;
  igdbId?: string | null;
  steamAppId?: string | null;
}

export interface FinderAsset {
  id: number;
  url: string;
  thumb: string;
  score: number;
  style: string;
}

export interface FinderAssets {
  grids: FinderAsset[];
  heroes: FinderAsset[];
  logos: FinderAsset[];
  icons: FinderAsset[];
}

export interface SteamMatch {
  id: string;
  name: string;
  metascore: string | null;
  image: string | null;
  platforms: string[];
}

export interface FinderGameDetails extends FinderGame {
  screenshots: string[];
  steamAppId: string | null;
  onSteam: boolean;
}

export interface PaginationMeta {
  page: number;
  perPage: number;
  total: number;
  totalPages: number;
}

export interface PaginatedGames {
  items: Game[];
  meta: PaginationMeta;
}

export type GameInput = Partial<Omit<Game, 'playCommand' | 'joinCommand'>>;

export function getGameLaunchCommand(game: Partial<Game> | null | undefined, operation: 'play' | 'join'): string | null | undefined {
  const command = operation === 'play' ? 'playCommand' : 'joinCommand';
  return game && Object.prototype.hasOwnProperty.call(game, command) ? game[command] : game?.[operation];
}

export interface ListGamesParams {
  page?: number;
  perPage?: number;
  search?: string;
  type?: string;
  status?: string;
}

// Game key types
export interface GameKey {
  id: number;
  key: string;
  claimedBy: number | null;
  claimedByName: string | null;
  claimedAt: string | null;
  createdAt: string;
}

export interface ClaimedKeyInfo {
  id: number;
  key: string;
  claimedAt: string | null;
}

export interface UserKeyStatus {
  claimedKey: ClaimedKeyInfo | null;
  availableCount: number;
}

export interface AdminKeyList {
  keys: GameKey[];
}

export async function listGames(params?: ListGamesParams) {
  const { data } = await api.get<PaginatedGames>('/games', { params });
  return data;
}

export async function getGame(id: string) {
  const { data } = await api.get<Game>(`/games/${id}`);
  return data;
}

export interface RepositoryUpgradeRevision {
  generation: string | null;
  revision: number | null;
  digest: string | null;
}

export interface GameRepositoryUpgradeStatus {
  status: 'not_tracked' | 'unavailable' | 'missing' | 'unsupported' | 'recreated' | 'up_to_date' | 'update_available';
  current: RepositoryUpgradeRevision;
  latest: RepositoryUpgradeRevision | null;
  localToken?: string;
}

export interface GameRepositoryUpgradeTarget {
  generation: string;
  revision: number;
  digest: string;
  localToken: string;
}

export async function getGameRepositoryUpgrade(id: string) {
  const { data } = await api.get<GameRepositoryUpgradeStatus>(`/games/${encodeURIComponent(id)}/repository-upgrade`);
  return data;
}

export async function upgradeGameRepository(id: string, target: GameRepositoryUpgradeTarget) {
  const { data } = await api.post<Game>(`/games/${encodeURIComponent(id)}/repository-upgrade`, target, { timeout: 0 });
  return data;
}

export async function takeOverGame(id: string) {
  const { data } = await api.post<Game>(`/games/${encodeURIComponent(id)}/take-over`);
  return data;
}

export async function createGame(payload: GameInput) {
  const { data } = await api.post<Game>('/games', payload);
  return data;
}

export async function updateGame(id: string, payload: GameInput) {
  const { data } = await api.patch<Game>(`/games/${id}`, payload);
  return data;
}

export async function deleteGame(id: string) {
  await api.delete(`/games/${id}`);
}

export async function uploadGameImages(files: Record<string, File>) {
  const formData = new FormData();
  for (const [field, file] of Object.entries(files)) {
    if (file) formData.append(field, file);
  }
  const { data } = await api.post<Record<string, string>>('/games/upload', formData, {
    headers: { 'Content-Type': 'multipart/form-data' },
  });
  return data;
}

export async function uploadGameArchive(file: File) {
  const formData = new FormData();
  formData.append('archive', file);
  const { data } = await api.post<{ archive: string }>('/games/upload-archive', formData, {
    headers: { 'Content-Type': 'multipart/form-data' },
  });
  return data.archive;
}

export async function exportGame(id: string): Promise<void> {
  downloadAttachment(`/games/${encodeURIComponent(id)}/export`);
}

// Game finder status
export async function getFinderStatus() {
  const { data } = await api.get<{ rawg: boolean; steamgriddb: boolean; igdb: boolean }>(
    '/games/finder/status',
  );
  return data;
}

// Game finder search (RAWG)
export async function searchFinder(search: string) {
  const { data } = await api.get<{ items: FinderGame[] }>(
    '/games/finder/search',
    { params: { search } },
  );
  return data.items;
}

export async function getFinderIcon(gameId: string) {
  const { data } = await api.get<{ icon: string | null }>(
    `/games/finder/${gameId}/icon`,
  );
  return data.icon;
}

// Get full game details from a specific provider (description, steam ID)
export async function getFinderDetails(provider: string, externalId: string) {
  const { data } = await api.get<FinderGameDetails>(
    `/games/finder/details/${provider}/${externalId}`,
  );
  return data;
}

// Steam Store search (for Steam App ID)
export async function searchSteamStore(search: string) {
  const { data } = await api.get<{ items: SteamMatch[] }>(
    '/games/finder/steam/search',
    { params: { search } },
  );
  return data.items;
}
export async function searchSteamGridDb(search: string) {
  const { data } = await api.get<{ items: FinderGame[] }>(
    '/games/finder/steamgrid/search',
    { params: { search } },
  );
  return data.items;
}

// Game finder assets (SteamGridDB)
export async function getFinderAssets(gameId: string) {
  const { data } = await api.get<FinderAssets>('/games/finder/assets', {
    params: { gameId },
  });
  return data;
}

export interface GameDigType {
  type: string;
  name: string;
  port: number | null;
}

export interface FinderArtworkInput {
  sgdbId: string;
  assets: { grid?: number; hero?: number; logo?: number; icon?: number };
}

export type FinderArtworkImages = Partial<Pick<Game, 'imageCard' | 'heroImage' | 'logo' | 'icon'>>;

export async function downloadFinderArtwork(payload: FinderArtworkInput) {
  const { data } = await api.post<FinderArtworkImages>('/games/finder/artwork', payload);
  return data;
}

export async function importFromFinder(payload: {
  rawgId?: string;
  igdbId?: string;
  sgdbId?: string;
  steamAppId?: string;
  assets?: { grid?: number; hero?: number; logo?: number; icon?: number };
  overrides?: Record<string, unknown>;
}) {
  const { data } = await api.post<Game>('/games/finder/import', payload);
  return data;
}

// List all GameDig-supported protocols (for the finder's type picker)
export async function listGameDigTypes() {
  const { data } = await api.get<{ items: GameDigType[] }>('/query/types');
  return data.items;
}

// Game keys API
export async function listKeys(gameId: string): Promise<AdminKeyList | UserKeyStatus> {
  const { data } = await api.get<AdminKeyList | UserKeyStatus>(`/games/${gameId}/keys`);
  return data;
}

export async function addKey(gameId: string, key: string): Promise<GameKey> {
  const { data } = await api.post<GameKey>(`/games/${gameId}/keys`, { key });
  return data;
}

export async function claimKey(gameId: string): Promise<GameKey> {
  const { data } = await api.post<GameKey>(`/games/${gameId}/keys/claim`);
  return data;
}

export async function deleteKey(gameId: string, keyId: number): Promise<void> {
  await api.delete(`/games/${gameId}/keys/${keyId}`);
}

export async function assignKey(gameId: string, keyId: number, userId: number): Promise<GameKey> {
  const { data } = await api.post<GameKey>(`/games/${gameId}/keys/${keyId}/assign`, { userId });
  return data;
}

export async function unassignKey(gameId: string, keyId: number): Promise<GameKey> {
  const { data } = await api.post<GameKey>(`/games/${gameId}/keys/${keyId}/unassign`);
  return data;
}

// Admin: list users for dropdown
export interface AdminUserOption {
  id: number;
  email: string | null;
  displayName: string | null;
}

export async function listUsers(params?: { search?: string; perPage?: number }) {
  const { data } = await api.get<{ items: AdminUserOption[] }>('/admin/users', {
    params: { perPage: 100, ...params },
  });
  return data.items;
}
