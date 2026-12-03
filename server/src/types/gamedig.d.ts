/**
 * Minimal type declarations for the gamedig package (v5.x).
 * GameDig ships no TypeScript types — this covers only the fields we read.
 */
declare module 'gamedig' {
  export interface GameDigQueryOptions {
    type: string;
    host: string;
    address?: string;
    port?: number;
    maxRetries?: number;
    socketTimeout?: number;
    attemptTimeout?: number;
    givenPortOnly?: boolean;
    ipFamily?: 0 | 4 | 6;
    debug?: boolean;
    requestRules?: boolean;
    requestPlayers?: boolean;
    stripColors?: boolean;
    portCache?: boolean;
    checkOldIDs?: boolean;
  }

  export interface GameDigPlayer {
    name: string;
    raw?: Record<string, unknown>;
  }

  export interface GameDigState {
    name: string;
    map: string;
    password: boolean;
    numplayers: number | string;
    maxplayers: number | string;
    players: GameDigPlayer[];
    bots: GameDigPlayer[];
    connect: string;
    ping: number;
    queryPort: number;
    version: string;
    raw: Record<string, unknown>;
  }

  export class GameDig {
    static query(options: GameDigQueryOptions): Promise<GameDigState>;
    static getInstance(): GameDig;
    query(options: GameDigQueryOptions): Promise<GameDigState>;
  }

  export const games: Record<string, { name: string; options: Record<string, unknown> }>;
  export const protocols: Record<string, unknown>;
}
