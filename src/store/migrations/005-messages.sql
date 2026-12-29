-- Each message of Daniel's that is taken in, by the door's id of it: it is answered once, however often it is seen.
-- turn is its stored turn, and NULL for one that was too old to be answered.
CREATE TABLE messages (
  id TEXT PRIMARY KEY,
  at TEXT NOT NULL,
  turn INTEGER
);
