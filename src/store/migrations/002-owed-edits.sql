-- The words a closed three-day card's message is still to be rewritten as; NULL when it is owed nothing.
ALTER TABLE cards ADD COLUMN owed TEXT;
-- When a brief's message was found to be gone, after which it is not edited again.
ALTER TABLE day_posts ADD COLUMN gone_at TEXT;
