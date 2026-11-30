# Runbook: backup and restore

Shaped by skill: engineering:incident-response (recovery procedure) and engineering:deploy-checklist.

## Targets (to confirm with the owner)

| Target | Proposed | How it is met |
|---|---|---|
| RPO (max data loss) | **15 minutes** | Supabase point-in-time recovery (WAL archiving) — PITR granularity is seconds, so 15 min is comfortable |
| RTO (max downtime) | **1 hour** | PITR restore of a small database takes minutes; the rest is verification and redeploy |

Status: **to confirm** — PITR is a paid add-on and must be enabled on the production project. Without
PITR, Supabase daily backups give an RPO of up to 24 h; record that decision here if PITR is not bought.

## What is backed up

| Data | Backup | Notes |
|---|---|---|
| Postgres (`core`, `timeline`, module schemas, `auth`) | Supabase daily backups + PITR | everything business-critical |
| Storage buckets (`documents`, `receipts`) | **not** covered by database PITR | object versioning/export to be decided before file modules launch |
| Secrets | password manager + hosting platform secret store | not in git |
| Code, migrations, images | git + ghcr.io | images tagged by commit SHA |

## Restore procedure (production)

1. **Declare an incident** (SEV1 or SEV2, see runbook-incident.md). Name an incident commander.
2. **Freeze writes**: scale the API to zero or put the web app in maintenance; note the exact UTC time of
   the bad event (from `core.audit_log`, logs, or user report).
3. **Choose the recovery point**: a time just before the bad event. Prefer restoring into a **new
   project** (Supabase "Restore to new project" where available) so the damaged one stays for analysis;
   otherwise PITR in place (Database → Backups → Point in time).
4. **Restore** and wait for Supabase to report completion.
5. **Re-point** the API: if a new project was used, update `DATABASE_URL`, `SUPABASE_URL`,
   `SUPABASE_JWT_SECRET`/`SUPABASE_JWKS_URL`, `SUPABASE_SERVICE_ROLE_KEY`, and rebuild the web app with the
   new `NEXT_PUBLIC_SUPABASE_URL`/anon key; re-apply Auth settings (site URL, redirects, Google), and
   recreate the storage buckets.
6. **Verify** (checklist below), then bring the API back. The outbox resumes from rows still
   unpublished at the recovery point; consumers are idempotent, so redelivery is safe.
7. **Communicate** using the incident template; note the data window lost (recovery point → incident).
8. **Postmortem** within 5 working days.

## Verification checklist

- [ ] `/readyz` returns 200 and `outbox_lag_seconds` drains to near 0.
- [ ] `select count(*) from core.users, core.workspaces, core.projects` roughly matches pre-incident numbers.
- [ ] Latest `core.audit_log.created_at` is just before the recovery point.
- [ ] Sign in with email+password and Google on a test account; `/api/v1/me` lists workspaces.
- [ ] Open a workspace dashboard, a project, and the Activity page.
- [ ] `python -m aayama_api.cli list-jobs` runs; `select * from core.job_runs` looks sane.
- [ ] `select count(*) from core.outbox where dead_lettered_at is not null` — investigate any.

## Quarterly restore drill

Every quarter (first week of Jan/Apr/Jul/Oct):

1. Restore the production PITR to a **new, temporary** Supabase project at "now minus 1 hour".
2. Run the API locally (or a staging container) against it with read-only intent; run the verification
   checklist.
3. Time each step; record the measured RTO and the effective RPO below.
4. Delete the temporary project (it contains production data).
5. File follow-ups for any step that was slower than the target or unclear.

| Date | Operator | Recovery point | Measured RTO | Effective RPO | Issues / follow-ups |
|---|---|---|---|---|---|
| _first drill pending_ | | | | | |
