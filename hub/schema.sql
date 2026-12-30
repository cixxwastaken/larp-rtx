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
-- The fps-sorted run list walks this in order, so a page stops after its rows; the fastest board finds a group through it.
CREATE INDEX IF NOT EXISTS runs_fps ON runs (board_group, capped, fps_mean DESC, id DESC);
-- The "unusual" median finds each (board group, GPU) pair's counted runs through this, already in fps order.
CREATE INDEX IF NOT EXISTS runs_median ON runs (board_group, gpu, capped, hidden, fps_mean);
CREATE INDEX IF NOT EXISTS runs_key ON runs (key);

-- Reported chat messages waiting for a moderator (see chat.js). Day and minute are UTC, no seconds.
CREATE TABLE IF NOT EXISTS queue (
  id INTEGER PRIMARY KEY,
  day TEXT NOT NULL,
  minute TEXT NOT NULL,
  reporter TEXT NOT NULL,
  message_id TEXT NOT NULL,
  message_from TEXT NOT NULL,
  message_name TEXT NOT NULL,
  text TEXT NOT NULL,
  closed INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS queue_open ON queue (closed, id);

-- What moderators did (see moderation.js and chat.js). A date only, never a time of day.
CREATE TABLE IF NOT EXISTS modlog (
  id INTEGER PRIMARY KEY,
  day TEXT NOT NULL,
  moderator TEXT NOT NULL,
  action TEXT NOT NULL,
  target TEXT NOT NULL,
  detail TEXT NOT NULL DEFAULT ''
);

-- Custom names (added 2026-12-28). Re-running this file on the live database adds these and leaves the rest alone.
-- Names are unique ignoring case. Generated names never differ only in case, so this index builds on existing data.
CREATE UNIQUE INDEX IF NOT EXISTS accounts_name_lower ON accounts (lower(name));

-- A custom name its owner gave up (account deleted, or a moderator named them again). Never given out again.
CREATE TABLE IF NOT EXISTS retired_names (
  name_lower TEXT PRIMARY KEY,
  day TEXT NOT NULL
);

-- A player's request for a custom name: open until a moderator approves or declines it.
CREATE TABLE IF NOT EXISTS name_requests (
  id INTEGER PRIMARY KEY,
  key TEXT NOT NULL,
  name TEXT NOT NULL,
  day TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open'
);
CREATE UNIQUE INDEX IF NOT EXISTS name_requests_open ON name_requests (key) WHERE status = 'open';
CREATE INDEX IF NOT EXISTS name_requests_queue ON name_requests (status, id);
CREATE INDEX IF NOT EXISTS name_requests_key ON name_requests (key, id);

-- The board stamp (added 2026-12-29, see cache.js): one row, raised by every change to a shown name, a ban or a shown run,
-- so the cached boards on every server copy are dropped at once. Re-running this file adds it and leaves the rest alone.
CREATE TABLE IF NOT EXISTS board_stamp (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  version INTEGER NOT NULL
);

-- Tags shown next to a name (badges.js). Added by hand: INSERT INTO badges (key, badge) VALUES ('<hub id>', 'dev').
CREATE TABLE IF NOT EXISTS badges (
  key TEXT PRIMARY KEY,
  badge TEXT NOT NULL CHECK (badge IN ('dev'))
);
