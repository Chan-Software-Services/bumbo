-- How often an update to the release has failed, or 3 at once for one that is not to be tried again; NULL until one has.
-- From 3 on it is not tried again by itself.
ALTER TABLE releases ADD COLUMN tries INTEGER;
