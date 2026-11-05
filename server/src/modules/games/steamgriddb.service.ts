/**
 * @deprecated Moved to `finder/finder.service.ts`.
 * This file re-exports from the new location for backward compatibility.
 */
export {
  searchFinder as search,
  getFinderAssets as getAssets,
  getFinderIcon as getIconForGame,
  importGame,
  getProviderStatus,
} from './finder/finder.service';

export type {
  FinderGame as SteamGridDbSearchResult,
  FinderAssets as SteamGridDbAssetsResult,
  FinderAsset as SteamGridDbAsset,
} from './finder/types';
