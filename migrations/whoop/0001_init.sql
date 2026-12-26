-- WHOOP health data, one account.
--
-- Each record table keeps WHOOP's document whole in `raw` and generates from
-- it only the columns something looks rows up by, so a field WHOOP adds is
-- stored from the day it appears and reading it is a query, not a migration.
--
-- Timestamps inside `raw` are ISO 8601 in UTC. A `day` is a calendar day in
-- Asia/Shanghai, hence the '+8 hours'.

-- The one connected account: `id` can only be 1. `raw` is its profile.
CREATE TABLE connection (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  user_id INTEGER NOT NULL,
  access_token TEXT NOT NULL,
  -- Each refresh spends this and answers with the next one.
  refresh_token TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  connected_at INTEGER NOT NULL,
  -- When the newest records were last read (epoch ms).
  polled_at INTEGER NOT NULL DEFAULT 0,
  -- The day the profile and body measurements were last read.
  described_on TEXT,
  -- A sync holds the connection until then, so no two spend one refresh token.
  leased_until INTEGER NOT NULL DEFAULT 0,
  raw TEXT NOT NULL
);

-- Authorizations under way; each state is good for one callback.
CREATE TABLE oauth_states (
  state TEXT PRIMARY KEY,
  expires_at INTEGER NOT NULL
);

-- Webhook events waiting for the next sync, which removes them.
CREATE TABLE events (
  type TEXT NOT NULL,
  object_id TEXT NOT NULL,
  received_at INTEGER NOT NULL,
  PRIMARY KEY (type, object_id)
);

-- Collections whose history is still being read, and WHOOP's token for the
-- next page. A row is removed once its collection has been read to the end.
CREATE TABLE backfill (
  collection TEXT PRIMARY KEY,
  next_token TEXT
);

CREATE TABLE cycles (
  id INTEGER PRIMARY KEY,
  raw TEXT NOT NULL,
  start TEXT NOT NULL GENERATED ALWAYS AS (json_extract(raw, '$.start')) VIRTUAL
);
CREATE INDEX cycles_start ON cycles (start);

CREATE TABLE recoveries (
  cycle_id INTEGER PRIMARY KEY,
  raw TEXT NOT NULL,
  sleep_id TEXT NOT NULL GENERATED ALWAYS AS (json_extract(raw, '$.sleep_id')) VIRTUAL
);
CREATE INDEX recoveries_sleep ON recoveries (sleep_id);

CREATE TABLE sleeps (
  id TEXT PRIMARY KEY,
  raw TEXT NOT NULL,
  cycle_id INTEGER GENERATED ALWAYS AS (json_extract(raw, '$.cycle_id')) VIRTUAL,
  nap INTEGER GENERATED ALWAYS AS (json_extract(raw, '$.nap')) VIRTUAL,
  start TEXT NOT NULL GENERATED ALWAYS AS (json_extract(raw, '$.start')) VIRTUAL,
  "end" TEXT NOT NULL GENERATED ALWAYS AS (json_extract(raw, '$.end')) VIRTUAL
);
CREATE INDEX sleeps_cycle ON sleeps (cycle_id);
CREATE INDEX sleeps_start ON sleeps (start);

CREATE TABLE workouts (
  id TEXT PRIMARY KEY,
  raw TEXT NOT NULL,
  start TEXT NOT NULL GENERATED ALWAYS AS (json_extract(raw, '$.start')) VIRTUAL
);
CREATE INDEX workouts_start ON workouts (start);

-- Height, weight and maximum heart rate, one row per day they changed.
CREATE TABLE body_measurements (
  day TEXT PRIMARY KEY,
  raw TEXT NOT NULL
);

-- The day each cycle stands for. A cycle opens when its owner falls asleep,
-- often before midnight, and belongs to the day they wake up on: the end of
-- its main sleep, or eight hours in when no sleep was recorded.
CREATE VIEW days AS
SELECT
  date(COALESCE(s."end", datetime(c.start, '+8 hours')), '+8 hours') AS day,
  c.id AS cycle_id,
  s.id AS sleep_id
FROM cycles c
LEFT JOIN recoveries r ON r.cycle_id = c.id
LEFT JOIN sleeps s ON s.id = COALESCE(
  r.sleep_id,
  (SELECT id FROM sleeps WHERE cycle_id = c.id AND NOT nap ORDER BY "end" DESC LIMIT 1)
);
