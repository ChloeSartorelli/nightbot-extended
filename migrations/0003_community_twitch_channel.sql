ALTER TABLE communities ADD COLUMN twitch_channel_id TEXT;
ALTER TABLE communities ADD COLUMN twitch_channel_name TEXT CHECK ((twitch_channel_id IS NULL) = (twitch_channel_name IS NULL));
CREATE UNIQUE INDEX communities_twitch_channel_unique ON communities (twitch_channel_id);
