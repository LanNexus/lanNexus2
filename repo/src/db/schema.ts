export const CREATE_GAMES_TABLE = `
CREATE TABLE IF NOT EXISTS games (
  id               TEXT PRIMARY KEY,
  name             TEXT NOT NULL,
  type             TEXT NOT NULL,
  status           TEXT NOT NULL,
  description      TEXT,
  needs_key        INTEGER NOT NULL DEFAULT 0,
  icon             TEXT,
  logo             TEXT,
  header_image     TEXT,
  image_card       TEXT,
  hero_image       TEXT,
  executable       TEXT,
  executables      TEXT,
  steam_app_id     TEXT,
  rawg_id          TEXT,
  steam_grid_db_id TEXT,
  manifest         TEXT NOT NULL,
  sha256           TEXT NOT NULL,
  size             INTEGER NOT NULL,
  updated_at       TEXT NOT NULL,
  created_at       TEXT NOT NULL,
  ingested_at      TEXT NOT NULL
);
`;

export const CREATE_INDEXES = [
  'CREATE INDEX IF NOT EXISTS idx_games_type ON games(type);',
  'CREATE INDEX IF NOT EXISTS idx_games_status ON games(status);',
  'CREATE INDEX IF NOT EXISTS idx_games_name ON games(name);',
  'CREATE INDEX IF NOT EXISTS idx_games_updated_at ON games(updated_at);',
  'CREATE INDEX IF NOT EXISTS idx_games_sha256 ON games(sha256);',
];

export const CREATE_SERVERS_TABLE = `
CREATE TABLE IF NOT EXISTS servers (
  id               TEXT PRIMARY KEY,
  name             TEXT NOT NULL,
  game_id          TEXT,
  game_name        TEXT,
  manifest         TEXT NOT NULL,
  sha256           TEXT NOT NULL,
  size             INTEGER NOT NULL,
  updated_at       TEXT NOT NULL,
  created_at       TEXT NOT NULL,
  ingested_at      TEXT NOT NULL
);
`;

export const CREATE_SERVER_INDEXES = [
  'CREATE INDEX IF NOT EXISTS idx_servers_name ON servers(name);',
  'CREATE INDEX IF NOT EXISTS idx_servers_game_id ON servers(game_id);',
  'CREATE INDEX IF NOT EXISTS idx_servers_sha256 ON servers(sha256);',
];

export const CREATE_REPOSITORY_REVISIONS_TABLES = [
  `CREATE TABLE IF NOT EXISTS repository_items (
    kind TEXT NOT NULL CHECK (kind IN ('game', 'server')),
    item_id TEXT NOT NULL,
    generation TEXT NOT NULL,
    PRIMARY KEY (kind, item_id),
    UNIQUE (kind, item_id, generation)
  );`,
  `CREATE TABLE IF NOT EXISTS repository_revisions (
    kind TEXT NOT NULL,
    item_id TEXT NOT NULL,
    generation TEXT NOT NULL,
    revision INTEGER NOT NULL CHECK (revision > 0),
    sha256 TEXT NOT NULL,
    size INTEGER NOT NULL CHECK (size >= 0),
    manifest TEXT NOT NULL,
    created_at TEXT NOT NULL,
    PRIMARY KEY (kind, item_id, generation, revision),
    FOREIGN KEY (kind, item_id, generation)
      REFERENCES repository_items(kind, item_id, generation) ON DELETE CASCADE
  );`,
];

export interface GameRow {
  id: string;
  name: string;
  type: string;
  status: string;
  description: string | null;
  needs_key: number;
  icon: string | null;
  logo: string | null;
  header_image: string | null;
  image_card: string | null;
  hero_image: string | null;
  executable: string | null;
  executables: string | null;
  steam_app_id: string | null;
  rawg_id: string | null;
  steam_grid_db_id: string | null;
  manifest: string;
  sha256: string;
  size: number;
  updated_at: string;
  created_at: string;
  ingested_at: string;
}

export interface ServerRow {
  id: string;
  name: string;
  game_id: string | null;
  game_name: string | null;
  manifest: string;
  sha256: string;
  size: number;
  updated_at: string;
  created_at: string;
  ingested_at: string;
}
