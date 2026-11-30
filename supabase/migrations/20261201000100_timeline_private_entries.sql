-- Module: timeline
-- Private activity entries: events whose payload carries `_visible_to` (a user id) are shown only
-- to that user — for owner-private records (unlinked mail, expense claims) at workspace level.
alter table timeline.entries add column visible_to uuid references core.users(id) on delete cascade;
drop policy entries_read on timeline.entries;
create policy entries_read on timeline.entries for select to authenticated
  using (core.can_read_entity(workspace_id, project_id) and (visible_to is null or visible_to = auth.uid()));
