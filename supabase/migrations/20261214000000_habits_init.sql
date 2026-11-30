-- Module: habits
-- Habits with daily/weekly cadence and check-in logs, water, reading and learning goals (personal workspaces).
create schema if not exists habits;

create table habits.habits (
  id uuid primary key default core.uuid_v7(),
  workspace_id uuid not null references core.workspaces(id) on delete cascade,
  name text not null check (char_length(name) between 1 and 80),
  icon text not null default 'target',
  color text not null default '#6366f1' check (color ~ '^#[0-9a-fA-F]{6}$'),
  cadence text not null default 'daily' check (cadence in ('daily','weekly')),
  target_per_period integer not null default 1 check (target_per_period between 1 and 100),
  archived_at timestamptz,
  created_by uuid references core.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint habits_weekly_target check (cadence = 'daily' or target_per_period <= 7)
);
create index habits_ws_idx on habits.habits (workspace_id) where archived_at is null;
create trigger habits_touch before update on habits.habits for each row execute function core.touch_updated_at();

create table habits.habit_logs (
  id uuid primary key default core.uuid_v7(),
  workspace_id uuid not null references core.workspaces(id) on delete cascade,
  habit_id uuid not null references habits.habits(id) on delete cascade,
  log_date date not null,
  count integer not null default 1 check (count between 1 and 1000),
  created_by uuid references core.users(id) on delete set null,
  created_at timestamptz not null default now(),
  constraint habit_logs_habit_date_uq unique (habit_id, log_date)
);
create index habit_logs_ws_date_idx on habits.habit_logs (workspace_id, log_date);

-- One row per (habit, milestone, run) so habit.streak_milestone@1 fires once per streak run.
create table habits.habit_milestones (
  workspace_id uuid not null references core.workspaces(id) on delete cascade,
  habit_id uuid not null references habits.habits(id) on delete cascade,
  milestone integer not null,
  streak_start date not null,
  reached_at timestamptz not null default now(),
  primary key (habit_id, milestone, streak_start)
);

create table habits.water_logs (
  id uuid primary key default core.uuid_v7(),
  workspace_id uuid not null references core.workspaces(id) on delete cascade,
  log_date date not null,
  ml integer not null default 0 check (ml between 0 and 20000),
  updated_at timestamptz not null default now(),
  constraint water_logs_ws_date_uq unique (workspace_id, log_date)
);
create trigger water_logs_touch before update on habits.water_logs for each row execute function core.touch_updated_at();

create table habits.settings (
  workspace_id uuid primary key references core.workspaces(id) on delete cascade,
  water_goal_ml integer not null default 2000 check (water_goal_ml between 250 and 10000),
  updated_at timestamptz not null default now()
);
create trigger settings_touch before update on habits.settings for each row execute function core.touch_updated_at();

create table habits.books (
  id uuid primary key default core.uuid_v7(),
  workspace_id uuid not null references core.workspaces(id) on delete cascade,
  title text not null check (char_length(title) between 1 and 200),
  author text not null default '' check (char_length(author) <= 120),
  total_pages integer check (total_pages is null or total_pages between 1 and 100000),
  status text not null default 'want' check (status in ('reading','finished','want')),
  finished_at timestamptz,
  created_by uuid references core.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index books_ws_idx on habits.books (workspace_id, status);
create trigger books_touch before update on habits.books for each row execute function core.touch_updated_at();

create table habits.reading_sessions (
  id uuid primary key default core.uuid_v7(),
  workspace_id uuid not null references core.workspaces(id) on delete cascade,
  book_id uuid not null references habits.books(id) on delete cascade,
  read_on date not null,
  pages integer not null check (pages between 1 and 5000),
  created_at timestamptz not null default now()
);
create index reading_sessions_book_idx on habits.reading_sessions (book_id);
create index reading_sessions_ws_date_idx on habits.reading_sessions (workspace_id, read_on);

create table habits.learning_goals (
  id uuid primary key default core.uuid_v7(),
  workspace_id uuid not null references core.workspaces(id) on delete cascade,
  title text not null check (char_length(title) between 1 and 200),
  target_date date,
  progress_percent integer not null default 0 check (progress_percent between 0 and 100),
  notes text not null default '' check (char_length(notes) <= 2000),
  created_by uuid references core.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index learning_goals_ws_idx on habits.learning_goals (workspace_id);
create trigger learning_goals_touch before update on habits.learning_goals for each row execute function core.touch_updated_at();

-- RLS: second line of defence — read-only for `authenticated`, writes only via the API.
alter table habits.habits enable row level security;
alter table habits.habit_logs enable row level security;
alter table habits.habit_milestones enable row level security;
alter table habits.water_logs enable row level security;
alter table habits.settings enable row level security;
alter table habits.books enable row level security;
alter table habits.reading_sessions enable row level security;
alter table habits.learning_goals enable row level security;
grant usage on schema habits to authenticated, service_role;
grant select on all tables in schema habits to authenticated;
grant all on all tables in schema habits to service_role;
create policy habits_read on habits.habits for select to authenticated using (core.can_read_entity(workspace_id, null));
create policy habit_logs_read on habits.habit_logs for select to authenticated using (core.can_read_entity(workspace_id, null));
create policy habit_milestones_read on habits.habit_milestones for select to authenticated using (core.can_read_entity(workspace_id, null));
create policy water_logs_read on habits.water_logs for select to authenticated using (core.can_read_entity(workspace_id, null));
create policy settings_read on habits.settings for select to authenticated using (core.can_read_entity(workspace_id, null));
create policy books_read on habits.books for select to authenticated using (core.can_read_entity(workspace_id, null));
create policy reading_sessions_read on habits.reading_sessions for select to authenticated using (core.can_read_entity(workspace_id, null));
create policy learning_goals_read on habits.learning_goals for select to authenticated using (core.can_read_entity(workspace_id, null));
