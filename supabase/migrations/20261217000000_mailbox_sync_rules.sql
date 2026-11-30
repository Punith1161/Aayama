-- Module: mailbox
-- Account sync (Gmail / Hostinger Mail via the connectivity module) and client → project routing rules.
--  * mail_messages gains provenance (source, RFC Message-ID, provider id, source folder) and a per-owner
--    unique Message-ID so a message synced twice (or from two folders) is stored once.
--  * category_rules can also (or instead) link a message to a project, and can match the source folder.
--  * sync_configs: one per workspace connection; synced mail belongs to the user who enabled it.
--  * sync_cursors: incremental position per folder/label (IMAP UIDVALIDITY + last UID, Gmail internalDate).

create table mailbox.sync_configs (
  id uuid primary key default core.uuid_v7(),
  workspace_id uuid not null references core.workspaces(id) on delete cascade,
  provider text not null check (provider in ('gmail', 'hostinger_mail')),
  owner_id uuid not null references core.users(id) on delete cascade,
  enabled boolean not null default true,
  folders text[] not null default '{}',          -- extra IMAP folders / Gmail labels besides INBOX
  lookback_days int not null default 30 check (lookback_days between 1 and 365),
  last_synced_at timestamptz,
  last_status text check (last_status in ('ok', 'error')),
  last_error text check (length(last_error) <= 500),
  last_count int not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index sync_configs_ws_provider_idx on mailbox.sync_configs (workspace_id, provider);
create trigger sync_configs_touch before update on mailbox.sync_configs for each row execute function core.touch_updated_at();

create table mailbox.sync_cursors (
  id uuid primary key default core.uuid_v7(),
  workspace_id uuid not null references core.workspaces(id) on delete cascade,
  sync_id uuid not null references mailbox.sync_configs(id) on delete cascade,
  folder text not null check (length(folder) between 1 and 300),
  uidvalidity bigint,
  last_uid bigint,
  last_internal_date bigint,                      -- Gmail internalDate (ms since epoch)
  updated_at timestamptz not null default now()
);
create unique index sync_cursors_sync_folder_idx on mailbox.sync_cursors (sync_id, folder);
create trigger sync_cursors_touch before update on mailbox.sync_cursors for each row execute function core.touch_updated_at();

alter table mailbox.mail_messages
  add column source text not null default 'manual' check (source in ('manual', 'gmail', 'hostinger_mail')),
  add column message_id text check (length(message_id) <= 1000),
  add column external_id text check (length(external_id) <= 500),
  add column source_folder text check (length(source_folder) <= 300),
  add column sync_id uuid references mailbox.sync_configs(id) on delete set null;
create unique index mail_messages_owner_message_id_idx on mailbox.mail_messages (workspace_id, owner_id, message_id)
  where message_id is not null;

alter table mailbox.category_rules
  drop constraint category_rules_field_check,
  add constraint category_rules_field_check check (field in ('from', 'subject', 'body', 'folder')),
  add column match_type text not null default 'contains' check (match_type in ('contains', 'equals')),
  -- deleting the project only clears the routing; the rule keeps its category (see the trigger below)
  add column project_id uuid references core.projects(id) on delete set null,
  alter column category drop not null;
-- No "category or project" check constraint: it would make the set-null above fail for project-only rules.
-- The API requires an action on every rule; a rule left with none is deleted here.
create function mailbox.drop_actionless_rule() returns trigger
language plpgsql set search_path = mailbox, pg_temp as $$
begin
  delete from mailbox.category_rules where id = new.id;
  return null;
end $$;
create trigger category_rules_drop_actionless after update of project_id, category on mailbox.category_rules
  for each row when (new.category is null and new.project_id is null)
  execute function mailbox.drop_actionless_rule();

alter table mailbox.sync_configs enable row level security;
alter table mailbox.sync_cursors enable row level security;   -- no policy: API only
grant select on mailbox.sync_configs, mailbox.sync_cursors to authenticated;
grant all on mailbox.sync_configs, mailbox.sync_cursors to service_role;
create policy sync_configs_read on mailbox.sync_configs for select to authenticated
  using (core.can_read_entity(workspace_id, null));
