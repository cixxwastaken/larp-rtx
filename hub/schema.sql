-- Apply with: wrangler d1 execute larprtx-hub --file schema.sql
-- Dates are YYYY-MM-DD in UTC. No address and no time of day is stored.
CREATE TABLE IF NOT EXISTS accounts (
  key TEXT PRIMARY KEY,
  name TEXT UNIQUE NOT NULL,
  joined TEXT NOT NULL,
  rerolled_on TEXT,
  free_reroll_used INTEGER NOT NULL DEFAULT 0,
  banned INTEGER NOT NULL DEFAULT 0,
  hardware TEXT,
  playtime_hours REAL,
  show_runs INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS accounts_joined ON accounts (joined);

-- Posted runs (see runs.js). Created here because profiles count and delete them.
CREATE TABLE IF NOT EXISTS runs (
  id INTEGER PRIMARY KEY,
  key TEXT NOT NULL,
  day TEXT NOT NULL,
  run_id TEXT NOT NULL,
  track TEXT NOT NULL,
  virage TEXT NOT NULL,
  track_hash TEXT NOT NULL,
  board_group TEXT NOT NULL,
  gpu TEXT,
  gpu_vendor TEXT,
  launcher TEXT NOT NULL,
  resolution TEXT NOT NULL,
  capped INTEGER NOT NULL,
  fps_mean REAL NOT NULL,
  hidden INTEGER NOT NULL DEFAULT 0,
  body TEXT NOT NULL,
  UNIQUE (key, run_id, track_hash)
);
CREATE INDEX IF NOT EXISTS runs_board ON runs (board_group, capped, hidden);
CREATE INDEX IF NOT EXISTS runs_key ON runs (key);
