BEGIN;

-- Lets the dashboard show what was removed, and records link removals and link timeouts too.
ALTER TABLE twitch_mod_actions ADD COLUMN IF NOT EXISTS message_text TEXT;

ALTER TABLE twitch_mod_actions DROP CONSTRAINT IF EXISTS twitch_mod_actions_action_type_check;
ALTER TABLE twitch_mod_actions ADD CONSTRAINT twitch_mod_actions_action_type_check
    CHECK (action_type IN ('link_delete', 'link_timeout', 'word_delete', 'word_timeout', 'word_ban'));

COMMIT;
