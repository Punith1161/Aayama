-- Module: calendar
-- Events and meetings (agenda, attendees, action items). Times are stored in UTC (timestamptz);
-- clients render them in the viewer's timezone.
create schema if not exists calendar;

create table calendar.events (
  id uuid primary key default core.uuid_v7(),
  workspace_id uuid not null references core.workspaces(id) on delete cascade,
  project_id uuid references core.projects(id) on delete cascade,
  title text not null check (length(btrim(title)) between 1 and 200),
  description text not null default '',
  agenda text not null default '',
  kind text not null default 'event' check (kind in ('event', 'meeting')),
  starts_at timestamptz not null,
  ends_at timestamptz not null,
  all_day boolean not null default false,
  location text not null default '',
  created_by uuid not null references core.users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint events_time_order check (ends_at >= starts_at)
);
create index events_ws_time_idx on calendar.events (workspace_id, starts_at, id);
create index events_ws_end_idx on calendar.events (workspace_id, ends_at);
create index events_project_idx on calendar.events (project_id, starts_at) where project_id is not null;
create trigger events_touch before update on calendar.events
  for each row execute function core.touch_updated_at();

create table calendar.event_attendees (
  id uuid primary key default core.uuid_v7(),
  workspace_id uuid not null references core.workspaces(id) on delete cascade,
  event_id uuid not null references calendar.events(id) on delete cascade,
  user_id uuid references core.users(id) on delete cascade,
  email text,
  response text not null default 'pending' check (response in ('pending', 'accepted', 'declined', 'tentative')),
  created_at timestamptz not null default now(),
  constraint attendees_who check (user_id is not null or email is not null)
);
create unique index attendees_event_user_uq on calendar.event_attendees (event_id, user_id) where user_id is not null;
create unique index attendees_event_email_uq on calendar.event_attendees (event_id, lower(email))
  where user_id is null and email is not null;
create index attendees_user_idx on calendar.event_attendees (user_id) where user_id is not null;
create index attendees_ws_idx on calendar.event_attendees (workspace_id);

create table calendar.action_items (
  id uuid primary key default core.uuid_v7(),
  workspace_id uuid not null references core.workspaces(id) on delete cascade,
  event_id uuid not null references calendar.events(id) on delete cascade,
  title text not null check (length(btrim(title)) between 1 and 300),
  assignee_id uuid references core.users(id) on delete set null,
  due_date date,
  created_by uuid not null references core.users(id),
  created_at timestamptz not null default now()
);
create index action_items_event_idx on calendar.action_items (event_id, created_at);
create index action_items_ws_idx on calendar.action_items (workspace_id);

-- RLS: second line of defence — read-only for `authenticated`, writes only via the API.
alter table calendar.events enable row level security;
alter table calendar.event_attendees enable row level security;
alter table calendar.action_items enable row level security;
grant usage on schema calendar to authenticated, service_role;
grant select on all tables in schema calendar to authenticated;
grant all on all tables in schema calendar to service_role;
create policy events_read on calendar.events for select to authenticated
  using (core.can_read_entity(workspace_id, project_id));
create policy attendees_read on calendar.event_attendees for select to authenticated
  using (exists (select 1 from calendar.events e
                 where e.id = event_id and core.can_read_entity(e.workspace_id, e.project_id)));
create policy action_items_read on calendar.action_items for select to authenticated
  using (exists (select 1 from calendar.events e
                 where e.id = event_id and core.can_read_entity(e.workspace_id, e.project_id)));
