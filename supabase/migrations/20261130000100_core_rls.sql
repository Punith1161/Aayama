-- Module: core
-- Row Level Security: helper functions + read policies for every core table.
--
-- Model (see docs/adr/0004-permissions-model.md):
--  * The API connects with a privileged role and enforces capabilities itself (first line).
--  * RLS is the second line: anything reaching Postgres as `authenticated`
--    (e.g. the Supabase JS client / PostgREST) can only READ rows the user may see.
--    No insert/update/delete policies exist for `authenticated`; writes go through the API.

-- ---------------------------------------------------------------------------
-- Role ranks
-- ---------------------------------------------------------------------------
create or replace function core.workspace_role_rank(r text) returns integer
language sql immutable as $$
  select case r when 'viewer' then 1 when 'editor' then 2 when 'manager' then 3 else 0 end
$$;

create or replace function core.project_role_rank(r text) returns integer
language sql immutable as $$
  select case r when 'viewer' then 1 when 'contributor' then 2 when 'lead' then 3 when 'owner' then 4 else 0 end
$$;

-- ---------------------------------------------------------------------------
-- Helpers (SECURITY DEFINER so they can read membership tables under RLS)
-- ---------------------------------------------------------------------------
create or replace function core.org_role(p_org_id uuid, p_user_id uuid default auth.uid()) returns text
language sql stable security definer set search_path = core, pg_temp as $$
  select m.role from core.organisation_members m
  join core.organisations o on o.id = m.org_id and o.deleted_at is null
  where m.org_id = p_org_id and m.user_id = p_user_id
$$;

create or replace function core.is_org_member(p_org_id uuid) returns boolean
language sql stable security definer set search_path = core, pg_temp as $$
  select core.org_role(p_org_id) is not null
$$;

create or replace function core.is_org_admin(p_org_id uuid) returns boolean
language sql stable security definer set search_path = core, pg_temp as $$
  select coalesce(core.org_role(p_org_id) in ('owner','admin'), false)
$$;

-- Effective workspace role: explicit membership, else org owner/admin => manager.
-- Personal workspaces only ever have explicit members (privacy rule, §14).
create or replace function core.workspace_role(p_ws_id uuid, p_user_id uuid default auth.uid()) returns text
language sql stable security definer set search_path = core, pg_temp as $$
  select coalesce(
    (select wm.role from core.workspace_members wm
       join core.workspaces w on w.id = wm.workspace_id and w.deleted_at is null
      where wm.workspace_id = p_ws_id and wm.user_id = p_user_id
        and (w.org_id is null or core.org_role(w.org_id, p_user_id) in ('owner','admin','member'))),
    (select 'manager' from core.workspaces w
      where w.id = p_ws_id and w.deleted_at is null and w.type = 'organisation'
        and core.org_role(w.org_id, p_user_id) in ('owner','admin'))
  )
$$;

create or replace function core.is_workspace_member(p_ws_id uuid, p_user_id uuid default auth.uid()) returns boolean
language sql stable security definer set search_path = core, pg_temp as $$
  select core.workspace_role(p_ws_id, p_user_id) is not null
$$;

create or replace function core.has_workspace_role(p_ws_id uuid, p_min_role text) returns boolean
language sql stable security definer set search_path = core, pg_temp as $$
  select core.workspace_role_rank(core.workspace_role(p_ws_id)) >= core.workspace_role_rank(p_min_role)
$$;

-- Effective project role: explicit project membership; workspace managers act as 'lead'.
create or replace function core.project_role(p_project_id uuid, p_user_id uuid default auth.uid()) returns text
language sql stable security definer set search_path = core, pg_temp as $$
  with explicit as (
    select pm.role from core.project_members pm
    join core.projects p on p.id = pm.project_id
    join core.workspaces w on w.id = p.workspace_id and w.deleted_at is null
    where pm.project_id = p_project_id and pm.user_id = p_user_id
      and (w.org_id is null or core.org_role(w.org_id, p_user_id) is not null)
  ), managed as (
    select 'lead'::text as role from core.projects p
    where p.id = p_project_id and core.workspace_role(p.workspace_id, p_user_id) = 'manager'
  )
  select role from (select role from explicit union all select role from managed) r
  order by core.project_role_rank(role) desc limit 1
$$;

create or replace function core.has_project_role(p_project_id uuid, p_min_role text, p_user_id uuid default auth.uid())
returns boolean
language sql stable security definer set search_path = core, pg_temp as $$
  select core.project_role_rank(core.project_role(p_project_id, p_user_id)) >= core.project_role_rank(p_min_role)
$$;

-- Read rule for module entities: project-scoped rows need project access,
-- workspace-scoped rows need workspace membership (guests therefore see only their projects).
create or replace function core.can_read_entity(p_ws_id uuid, p_project_id uuid, p_user_id uuid default auth.uid())
returns boolean
language sql stable security definer set search_path = core, pg_temp as $$
  select case when p_project_id is null then core.is_workspace_member(p_ws_id, p_user_id)
              else core.has_project_role(p_project_id, 'viewer', p_user_id) end
$$;

create or replace function core.shares_context_with(p_other uuid) returns boolean
language sql stable security definer set search_path = core, pg_temp as $$
  select p_other = auth.uid()
    or exists (select 1 from core.organisation_members a join core.organisation_members b on a.org_id = b.org_id
               where a.user_id = auth.uid() and b.user_id = p_other)
    or exists (select 1 from core.workspace_members a join core.workspace_members b on a.workspace_id = b.workspace_id
               where a.user_id = auth.uid() and b.user_id = p_other)
$$;

-- ---------------------------------------------------------------------------
-- Grants: read-only for authenticated; nothing for anon.
-- ---------------------------------------------------------------------------
grant usage on schema core to authenticated, service_role;
grant select on all tables in schema core to authenticated;
grant all on all tables in schema core to service_role;
grant execute on all functions in schema core to authenticated, service_role;
revoke select on core.join_codes, core.join_code_attempts, core.idempotency_keys, core.outbox, core.processed_events from authenticated;

-- ---------------------------------------------------------------------------
-- Enable RLS everywhere and add read policies
-- ---------------------------------------------------------------------------
do $$
declare t text;
begin
  for t in select tablename from pg_tables where schemaname = 'core' loop
    execute format('alter table core.%I enable row level security', t);
  end loop;
end $$;

create policy users_read on core.users for select to authenticated using (core.shares_context_with(id));

create policy organisations_read on core.organisations for select to authenticated
  using (deleted_at is null and core.is_org_member(id));
create policy organisation_members_read on core.organisation_members for select to authenticated
  using (core.is_org_member(org_id));
create policy invitations_read on core.invitations for select to authenticated
  using (core.is_org_admin(org_id) or lower(email) = lower(coalesce(auth.jwt() ->> 'email', '')));
create policy join_requests_read on core.join_requests for select to authenticated
  using (user_id = auth.uid() or core.is_org_admin(org_id));

create policy workspaces_read on core.workspaces for select to authenticated
  using (core.is_workspace_member(id)
         or exists (select 1 from core.projects p where p.workspace_id = workspaces.id and core.has_project_role(p.id, 'viewer')));
create policy workspace_members_read on core.workspace_members for select to authenticated
  using (core.is_workspace_member(workspace_id));
create policy workspace_modules_read on core.workspace_modules for select to authenticated
  using (core.is_workspace_member(workspace_id)
         or exists (select 1 from core.projects p where p.workspace_id = workspace_modules.workspace_id and core.has_project_role(p.id, 'viewer')));
create policy module_change_requests_read on core.module_change_requests for select to authenticated
  using (requested_by = auth.uid() or core.has_workspace_role(workspace_id, 'manager'));

create policy projects_read on core.projects for select to authenticated
  using (core.has_project_role(id, 'viewer'));
create policy project_members_read on core.project_members for select to authenticated
  using (core.has_project_role(project_id, 'viewer'));

create policy links_read on core.links for select to authenticated
  using (core.is_workspace_member(workspace_id));

create policy audit_log_read on core.audit_log for select to authenticated
  using ((workspace_id is not null and core.has_workspace_role(workspace_id, 'manager'))
         or (org_id is not null and core.is_org_admin(org_id)));

create policy slug_redirects_read on core.slug_redirects for select to authenticated using (true);

create policy dashboard_layouts_read on core.dashboard_layouts for select to authenticated using (user_id = auth.uid());
create policy dashboard_presets_read on core.dashboard_presets for select to authenticated using (user_id = auth.uid());
create policy user_nav_preferences_read on core.user_nav_preferences for select to authenticated using (user_id = auth.uid());
create policy onboarding_state_read on core.onboarding_state for select to authenticated using (user_id = auth.uid());
create policy notifications_read on core.notifications for select to authenticated using (user_id = auth.uid());

create policy feature_flags_read on core.feature_flags for select to authenticated using (true);
create policy feature_flag_overrides_read on core.feature_flag_overrides for select to authenticated
  using (user_id = auth.uid() or (workspace_id is not null and core.is_workspace_member(workspace_id)));
