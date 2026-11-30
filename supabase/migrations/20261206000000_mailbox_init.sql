-- Module: mailbox
-- Manually logged messages (IMAP/Gmail sync later, behind the `mail_sync` flag).
-- Messages are PRIVATE to their owner unless linked to a project; then project members can read them.
create schema if not exists mailbox;

create table mailbox.mail_accounts (
  id uuid primary key default core.uuid_v7(),
  workspace_id uuid not null references core.workspaces(id) on delete cascade,
  owner_id uuid not null references core.users(id) on delete cascade,
  label text not null check (length(btrim(label)) between 1 and 100),
  address text not null check (length(address) between 3 and 320),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index mail_accounts_owner_address_idx on mailbox.mail_accounts (workspace_id, owner_id, lower(address));
create trigger mail_accounts_touch before update on mailbox.mail_accounts for each row execute function core.touch_updated_at();

create table mailbox.mail_messages (
  id uuid primary key default core.uuid_v7(),
  workspace_id uuid not null references core.workspaces(id) on delete cascade,
  account_id uuid references mailbox.mail_accounts(id) on delete set null,
  owner_id uuid not null references core.users(id) on delete cascade,
  -- unlinking a deleted project makes the message private to its owner again
  project_id uuid references core.projects(id) on delete set null,
  direction text not null check (direction in ('inbound', 'outbound')),
  from_address text not null check (length(from_address) between 1 and 320),
  to_addresses text[] not null default '{}',
  subject text not null default '' check (length(subject) <= 500),
  body_text text not null default '' check (length(body_text) <= 100000),
  received_at timestamptz not null default now(),
  category text not null default 'inbox' check (category in ('inbox', 'important', 'follow_up', 'later', 'archived')),
  is_read boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index mail_messages_owner_idx on mailbox.mail_messages (workspace_id, owner_id, category, received_at desc, id desc);
create index mail_messages_project_idx on mailbox.mail_messages (project_id, received_at desc) where project_id is not null;
create trigger mail_messages_touch before update on mailbox.mail_messages for each row execute function core.touch_updated_at();

create table mailbox.category_rules (
  id uuid primary key default core.uuid_v7(),
  workspace_id uuid not null references core.workspaces(id) on delete cascade,
  owner_id uuid not null references core.users(id) on delete cascade,
  field text not null check (field in ('from', 'subject', 'body')),
  contains text not null check (length(btrim(contains)) between 1 and 200),
  category text not null check (category in ('inbox', 'important', 'follow_up', 'later', 'archived')),
  position int not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index category_rules_owner_idx on mailbox.category_rules (workspace_id, owner_id, position, created_at);
create trigger category_rules_touch before update on mailbox.category_rules for each row execute function core.touch_updated_at();

-- RLS: second line of defence — read-only for `authenticated`, writes only via the API.
alter table mailbox.mail_accounts enable row level security;
alter table mailbox.mail_messages enable row level security;
alter table mailbox.category_rules enable row level security;
grant usage on schema mailbox to authenticated, service_role;
grant select on all tables in schema mailbox to authenticated;
grant all on all tables in schema mailbox to service_role;
create policy mail_accounts_read on mailbox.mail_accounts for select to authenticated
  using (owner_id = auth.uid() and core.can_read_entity(workspace_id, null));
create policy mail_messages_read on mailbox.mail_messages for select to authenticated
  using ((owner_id = auth.uid() and core.can_read_entity(workspace_id, null))
         or (project_id is not null and core.can_read_entity(workspace_id, project_id)));
create policy category_rules_read on mailbox.category_rules for select to authenticated
  using (owner_id = auth.uid() and core.can_read_entity(workspace_id, null));
