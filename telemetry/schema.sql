-- LarpRTX performance reports. No IP address and no time of day are stored.
CREATE TABLE reports (
  id INTEGER PRIMARY KEY,
  day TEXT NOT NULL,          -- YYYY-MM-DD (UTC), no time of day
  install_id TEXT NOT NULL,
  launcher TEXT NOT NULL,
  gpu TEXT, cpu TEXT,
  report TEXT NOT NULL        -- the validated JSON, re-serialised from the checked fields
);
CREATE INDEX reports_install_day ON reports (install_id, day);
CREATE INDEX reports_day ON reports (day);
