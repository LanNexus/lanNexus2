/**
 * Shared types for the game finder system.
 *
 * A "finder" searches external game databases (RAWG, SteamGridDB, etc.)
 * to provide metadata and artwork for importing games.
 */

/** A single game result from a finder search. */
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
  onSteam?: boolean;
  /** Cross-provider identifiers, populated when results are merged. */
  rawgId?: string;
  igdbId?: string;
  steamAppId?: string | null;
}

/** Detailed game info (from a provider's detail endpoint). */
export interface FinderGameDetails extends FinderGame {
  screenshots: string[];
  steamAppId: string | null;
  onSteam: boolean;
}

/** An artwork asset from a provider like SteamGridDB. */
export interface FinderAsset {
  id: number;
  url: string;
  thumb: string;
  score: number;
  style: string;
}

/** Artwork collections from a provider. */
export interface FinderAssets {
  grids: FinderAsset[];
  heroes: FinderAsset[];
  logos: FinderAsset[];
  icons: FinderAsset[];
}

/** Interface that every finder provider must implement. */
export interface GameFinderProvider {
  /** Unique provider name (e.g. 'rawg', 'steamgriddb'). */
  readonly name: string;
  /** Whether the provider is configured and ready to use. */
  readonly configured: boolean;
  /** Search for games by name. */
  search(query: string): Promise<FinderGame[]>;
  /** Get detailed info for a specific game. */
  getDetails(externalId: string): Promise<FinderGameDetails>;
  /** Get artwork assets (optional — only some providers have this). */
  getAssets?(externalId: string): Promise<FinderAssets>;
}
