# Runbook: incident response

Shaped by skill: engineering:incident-response.

## Severity levels

| Level | Definition | Examples | Response |
|---|---|---|---|
| **SEV1** | Outage or data exposure for many users; data loss | API down; `/readyz` 503; a user can read another tenant's data; restore needed | Immediately, all hands; updates every 30 min |
| **SEV2** | Major feature broken or degraded for many users, workaround hard | sign-in failing; dispatcher stuck (outbox lag > 10 min); join codes failing for everyone | Within 1 hour; updates every hour |
| **SEV3** | Minor feature broken or one tenant affected, workaround exists | one module page errors; dead-lettered events from one consumer | Next working day |
| **SEV4** | Cosmetic / no user impact | log noise, small UI glitch | Backlog |

Any suspected cross-tenant data exposure or credential leak is SEV1 until proven otherwise.

## Roles

| Role | Responsibility |
|---|---|
| Incident commander (IC) | Owns the incident, decides, keeps the timeline, assigns roles; does not debug |
| Operations lead | Investigates and mitigates (rollback, scale, feature disable, restore) |
| Communications lead | Status updates to users and stakeholders using the template |
| Scribe | Timestamped log of actions and findings (can be the IC in a small team) |

In a one- or two-person team the IC also communicates; say so explicitly at the start.

## Response checklist

1. **Detect & declare**: open an incident channel/doc, assign severity and IC, start the timeline (UTC).
2. **Assess**: `/readyz`; recent deploys (`git log`, GitHub Actions); Sentry; logs by `request_id`;
   `core.outbox` lag and dead letters; Supabase status page.
3. **Mitigate first, fix later**:
   - Bad deploy → redeploy the previous image digest. If the release included a migration, it was
     expand-only by policy, so the previous API version still works.
   - Broken module → disable it per workspace (`PUT /workspaces/{id}/modules/{key} {enabled:false}`);
     its consumers then skip events.
   - Event consumer failing → fix forward, then `python -m aayama_api.cli replay-dead-letters`.
   - Join-code abuse → lower `JOIN_CODE_RATE_LIMIT` / `JOIN_CODE_IP_RATE_LIMIT`, revoke codes.
   - Leaked secret → rotate (RUNBOOK §5).
   - Data corruption → runbook-restore.md.
4. **Communicate** on the cadence for the severity.
5. **Resolve**: confirm with metrics/health and a user-path check; announce resolution.
6. **Postmortem**: SEV1/SEV2 within 5 working days, blameless.

## Communication template

```
[Aayama] <Investigating | Identified | Monitoring | Resolved> — <short title>
Severity: SEV<n>    Started: <YYYY-MM-DD HH:MM UTC>    Next update: <HH:MM UTC>

What is affected: <who / which feature / which workspaces>
What you may see: <symptoms in user terms>
What we are doing: <current action>
Workaround: <if any>
Data: <no data lost | data between X and Y may need re-entry>
```

## Postmortem template

```
# Postmortem: <title>  (SEV<n>, <date>)

## Summary
Two or three sentences: what happened, impact, duration.

## Impact
Users/workspaces affected, duration, data loss (RPO actually experienced), SLO budget consumed.

## Timeline (UTC)
- HH:MM  detection (how)
- HH:MM  declared, IC = …
- HH:MM  mitigation …
- HH:MM  resolved

## Root cause
The technical and process causes (5 whys). No individual blame.

## What went well / what went poorly / where we got lucky

## Action items
| Action | Type (prevent/detect/mitigate) | Owner | Due |
|---|---|---|---|
```

## Useful queries

```sql
-- Recent sensitive changes
select created_at, action, entity_type, entity_id, actor_id, data from core.audit_log
order by created_at desc limit 100;
-- Join-code attack signal
select ip, count(*) from core.join_code_attempts
where not success and created_at > now() - interval '1 hour' group by ip order by 2 desc;
-- Outbox health
select count(*) filter (where published_at is null and dead_lettered_at is null) as pending,
       count(*) filter (where dead_lettered_at is not null) as dead from core.outbox;
```
