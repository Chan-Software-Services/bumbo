-- When a card was given up on, its message gone; NULL if it has not been since this column came.
ALTER TABLE cards ADD COLUMN gone_at TEXT;
