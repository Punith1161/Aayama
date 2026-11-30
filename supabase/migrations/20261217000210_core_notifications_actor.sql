-- Module: core
-- Notifications remember who caused them (shown as "Asha assigned you …" in the panel).
alter table core.notifications add column if not exists actor_id uuid references core.users(id) on delete set null;
create index if not exists notifications_unread_idx on core.notifications (user_id) where read_at is null;
