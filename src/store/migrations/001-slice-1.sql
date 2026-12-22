-- Additive only: a release must run on a database that a later one has migrated (ADR 0003).
CREATE TABLE meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE firings (
  trigger TEXT NOT NULL,
  period TEXT NOT NULL,
  state TEXT NOT NULL, -- started, done, skipped
  at TEXT NOT NULL,
  detail TEXT,
  PRIMARY KEY (trigger, period)
);

CREATE TABLE activity (
  id INTEGER PRIMARY KEY,
  at TEXT NOT NULL,
  kind TEXT NOT NULL,
  detail TEXT NOT NULL -- JSON
);

CREATE TABLE day_posts (
  day TEXT PRIMARY KEY,
  channel_id TEXT NOT NULL,
  message_id TEXT NOT NULL,
  thread_id TEXT
);

CREATE TABLE cards (
  id INTEGER PRIMARY KEY,
  kind TEXT NOT NULL, -- three-day, update, update-failed, note
  subject TEXT NOT NULL,
  channel_id TEXT NOT NULL,
  message_id TEXT NOT NULL,
  state TEXT NOT NULL, -- open, answered, void
  answer TEXT,
  created_at TEXT NOT NULL,
  answered_at TEXT
);

CREATE TABLE conversations (
  id INTEGER PRIMARY KEY,
  thread_id TEXT NOT NULL UNIQUE,
  harness TEXT NOT NULL,
  harness_session TEXT,
  tainted INTEGER NOT NULL, -- 0, 1
  created_at TEXT NOT NULL,
  last_at TEXT NOT NULL
);

CREATE TABLE turns (
  id INTEGER PRIMARY KEY,
  conversation_id INTEGER NOT NULL,
  at TEXT NOT NULL,
  role TEXT NOT NULL, -- daniel, bumbo, tool
  origin TEXT NOT NULL, -- daniel, code, outside
  text TEXT NOT NULL
);

CREATE TABLE jobs (
  id INTEGER PRIMARY KEY,
  kind TEXT NOT NULL,
  priority INTEGER NOT NULL,
  payload TEXT NOT NULL, -- JSON
  state TEXT NOT NULL, -- queued, running, done, failed
  enqueued_at TEXT NOT NULL,
  started_at TEXT,
  finished_at TEXT,
  error TEXT
);

CREATE TABLE releases (
  tag TEXT PRIMARY KEY,
  commit_sha TEXT NOT NULL,
  state TEXT NOT NULL, -- offered, approved, installing, checked, failed, declined
  card_id INTEGER,
  reason TEXT,
  update_id TEXT,
  reported_update_id TEXT,
  at TEXT NOT NULL
);
