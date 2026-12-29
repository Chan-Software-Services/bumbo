-- How often an update to the release has failed, 3 for one that is not tried again by itself; NULL until one has.
ALTER TABLE releases ADD COLUMN tries INTEGER;
