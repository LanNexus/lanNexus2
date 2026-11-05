/**
 * @deprecated Moved to `finder/providers/steamgriddb.ts`.
 * This file re-exports from the new location for backward compatibility.
 */
export {
  steamgridDbProvider,
} from './finder/providers/steamgriddb';

export type {
  FinderAsset as SteamGridDbAsset,
  FinderGame,
  FinderAssets,
  FinderGameDetails,
} from './finder/types';
