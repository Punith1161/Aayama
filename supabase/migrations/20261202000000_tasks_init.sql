-- Module: tasks
-- Tasks, milestones, labels, subtasks (checklist), comments and dependencies.
create schema if not exists tasks;

-- ---------------------------------------------------------------------------
-- Milestones (always inside a project)
-- ---------------------------------------------------------------------------
create table tasks.milestones (
  id uuid primary key default core.uuid_v7(),
  workspace_id uuid not null references core.workspaces(id) on delete cascade,
  project_id uuid not null references core.projects(id) on delete cascade,
  title text not null check (char_length(title) between 1 and 200),
  description text not null default '',
  due_date date,
  completed_at timestamptz,
  created_by uuid not null references core.users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index milestones_project_idx on tasks.milestones (project_id, due_date);
create index milestones_ws_idx on tasks.milestones (workspace_id);
create trigger milestones_touch before update on tasks.milestones for each row execute function core.touch_updated_at();

-- ---------------------------------------------------------------------------
-- Tasks
-- ---------------------------------------------------------------------------
create table tasks.tasks (
  id uuid primary key default core.uuid_v7(),
  workspace_id uuid not null references core.workspaces(id) on delete cascade,
  project_id uuid references core.projects(id) on delete cascade,
  milestone_id uuid references tasks.milestones(id) on delete set null,
  title text not null check (char_length(title) between 1 and 300),
  description text not null default '',
  status text not null default 'todo' check (status in ('todo','in_progress','blocked','done')),
  priority text not null default 'medium' check (priority in ('low','medium','high','urgent')),
  due_date date,
  assignee_id uuid references core.users(id) on delete set null,
  position double precision not null default 0,          -- board ordering within a status column
  completed_at timestamptz,
  source_event_id uuid unique,                            -- idempotency for event-created tasks
  created_by uuid not null references core.users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint tasks_completed_consistent check ((status = 'done') = (completed_at is not null))
);
create index tasks_ws_status_pos_idx on tasks.tasks (workspace_id, status, position, id);
create index tasks_project_idx on tasks.tasks (project_id, status) where project_id is not null;
create index tasks_assignee_idx on tasks.tasks (workspace_id, assignee_id, due_date) where assignee_id is not null;
create index tasks_due_idx on tasks.tasks (workspace_id, due_date) where status <> 'done';
create index tasks_milestone_idx on tasks.tasks (milestone_id) where milestone_id is not null;
create index tasks_title_idx on tasks.tasks (workspace_id, lower(title) text_pattern_ops);
create trigger tasks_touch before update on tasks.tasks for each row execute function core.touch_updated_at();

-- ---------------------------------------------------------------------------
-- Labels (workspace-wide) and the task <-> label join
-- ---------------------------------------------------------------------------
create table tasks.task_labels (
  id uuid primary key default core.uuid_v7(),
  workspace_id uuid not null references core.workspaces(id) on delete cascade,
  name text not null check (char_length(name) between 1 and 40),
  color text not null default '#64748b',
  created_at timestamptz not null default now()
);
create unique index task_labels_name_uq on tasks.task_labels (workspace_id, lower(name));

create table tasks.task_label_assignments (
  workspace_id uuid not null references core.workspaces(id) on delete cascade,
  task_id uuid not null references tasks.tasks(id) on delete cascade,
  label_id uuid not null references tasks.task_labels(id) on delete cascade,
  primary key (task_id, label_id)
);
create index task_label_assignments_label_idx on tasks.task_label_assignments (label_id);

-- ---------------------------------------------------------------------------
-- Subtasks (checklist items)
-- ---------------------------------------------------------------------------
create table tasks.subtasks (
  id uuid primary key default core.uuid_v7(),
  workspace_id uuid not null references core.workspaces(id) on delete cascade,
  task_id uuid not null references tasks.tasks(id) on delete cascade,
  title text not null check (char_length(title) between 1 and 300),
  done boolean not null default false,
  position integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index subtasks_task_idx on tasks.subtasks (task_id, position);
create trigger subtasks_touch before update on tasks.subtasks for each row execute function core.touch_updated_at();

-- ---------------------------------------------------------------------------
-- Comments
-- ---------------------------------------------------------------------------
create table tasks.task_comments (
  id uuid primary key default core.uuid_v7(),
  workspace_id uuid not null references core.workspaces(id) on delete cascade,
  task_id uuid not null references tasks.tasks(id) on delete cascade,
  author_id uuid not null references core.users(id),
  body text not null check (char_length(body) between 1 and 10000),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index task_comments_task_idx on tasks.task_comments (task_id, created_at);
create trigger task_comments_touch before update on tasks.task_comments for each row execute function core.touch_updated_at();

-- ---------------------------------------------------------------------------
-- Dependencies: blocker_id blocks blocked_id
-- ---------------------------------------------------------------------------
create table tasks.task_dependencies (
  workspace_id uuid not null references core.workspaces(id) on delete cascade,
  blocker_id uuid not null references tasks.tasks(id) on delete cascade,
  blocked_id uuid not null references tasks.tasks(id) on delete cascade,
  created_by uuid not null references core.users(id),
  created_at timestamptz not null default now(),
  primary key (blocker_id, blocked_id),
  check (blocker_id <> blocked_id)
);
create index task_dependencies_blocked_idx on tasks.task_dependencies (blocked_id);

-- ---------------------------------------------------------------------------
-- RLS: read-only for `authenticated`; writes only through the API.
-- ---------------------------------------------------------------------------
alter table tasks.milestones enable row level security;
alter table tasks.tasks enable row level security;
alter table tasks.task_labels enable row level security;
alter table tasks.task_label_assignments enable row level security;
alter table tasks.subtasks enable row level security;
alter table tasks.task_comments enable row level security;
alter table tasks.task_dependencies enable row level security;

grant usage on schema tasks to authenticated, service_role;
grant select on all tables in schema tasks to authenticated;
grant all on all tables in schema tasks to service_role;

create policy milestones_read on tasks.milestones for select to authenticated
  using (core.can_read_entity(workspace_id, project_id));
create policy tasks_read on tasks.tasks for select to authenticated
  using (core.can_read_entity(workspace_id, project_id));
-- Labels are workspace vocabulary: members see them; project guests see labels used on tasks they can read.
create policy task_labels_read on tasks.task_labels for select to authenticated
  using (core.can_read_entity(workspace_id, null)
         or exists (select 1 from tasks.task_label_assignments a join tasks.tasks t on t.id = a.task_id
                    where a.label_id = task_labels.id and core.can_read_entity(t.workspace_id, t.project_id)));
create policy task_label_assignments_read on tasks.task_label_assignments for select to authenticated
  using (exists (select 1 from tasks.tasks t where t.id = task_id and core.can_read_entity(t.workspace_id, t.project_id)));
create policy subtasks_read on tasks.subtasks for select to authenticated
  using (exists (select 1 from tasks.tasks t where t.id = task_id and core.can_read_entity(t.workspace_id, t.project_id)));
create policy task_comments_read on tasks.task_comments for select to authenticated
  using (exists (select 1 from tasks.tasks t where t.id = task_id and core.can_read_entity(t.workspace_id, t.project_id)));
create policy task_dependencies_read on tasks.task_dependencies for select to authenticated
  using (exists (select 1 from tasks.tasks t where t.id = blocked_id and core.can_read_entity(t.workspace_id, t.project_id))
         and exists (select 1 from tasks.tasks t where t.id = blocker_id and core.can_read_entity(t.workspace_id, t.project_id)));
