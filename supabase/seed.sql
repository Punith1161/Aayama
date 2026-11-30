-- Local/staging seed. Feature flags used by the platform.
insert into core.feature_flags (key, description, enabled_default) values
  ('whiteboards', 'Whiteboards module (phase 7)', false),
  ('mail_sync', 'IMAP/Gmail sync for Mailbox', false)
on conflict (key) do nothing;
