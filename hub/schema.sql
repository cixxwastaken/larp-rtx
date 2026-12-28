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
