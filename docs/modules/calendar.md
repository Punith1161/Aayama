# Calendar module (`calendar`)

Events and meetings for a workspace or a project. Meetings carry an agenda, attendees and action items.
Schema `calendar` (migration `20261203000000_calendar_init.sql`). Times are stored as UTC `timestamptz`;
the web app renders them in the browser's timezone (the workspace timezone is not exposed to the frontend yet).

## Permissions

| Capability | Default |
|---|---|
| `event.read` | workspace viewer / project viewer |
| `event.create`, `event.update` | workspace editor / project contributor |
| `event.delete` | workspace editor / project lead |

Project events (`project_id` set) are visible only to project members (guests included); workspace events to
workspace members. Every read uses `core.can_read_entity`. Attendees may update their own reply or leave an
event without `event.update`.

## HTTP API (under `/api/v1/workspaces/{ws}`)

| Method | Path | Notes |
|---|---|---|
| GET | `/calendar/events?start=&end=&project_id=&kind=&mine=&limit=&cursor=` | events overlapping `[start, end)`, ordered by start; cursor pagination |
| POST | `/calendar/events` | `Idempotency-Key`; body `{title, kind, starts_at, ends_at?, all_day, location, description, agenda, project_id?, attendees: [{user_id}|{email}]}`; returns `ETag` |
| GET | `/calendar/events/{id}` | detail with attendees and action items; `ETag` |
| PATCH | `/calendar/events/{id}` | partial; `If-Match` → 412 on conflict; moving `starts_at` keeps the duration |
| DELETE | `/calendar/events/{id}` | audited |
| GET | `/calendar/events/{id}.ics` | iCalendar export of one event |
| POST | `/calendar/events/{id}/attendees` | body: list of `{user_id}` or `{email}` |
| PATCH | `/calendar/events/{id}/attendees/{attendee_id}` | `{response: pending|accepted|declined|tentative}` |
| DELETE | `/calendar/events/{id}/attendees/{attendee_id}` | |
| POST | `/calendar/events/{id}/action-items` | meetings only; `{title, assignee_id?, due_date?}` |
| DELETE | `/calendar/events/{id}/action-items/{item_id}` | |

Timestamps must carry an offset (naive values → 422). `ends_at` defaults to start + 1 h (+1 day when all-day).

## Events emitted

| Event | Payload |
|---|---|
| `event.created@1`, `event.updated@1`, `event.deleted@1` | `{event_id, title, kind, starts_at, ends_at, all_day, project_id, path}` (`updated` adds `changed: [fields]`) |
| `meeting.action_item_created@1` | `{item_id, meeting_id, title, assignee_id\|null, due_date\|null, project_id\|null, path}` |

`path` is `calendar?event=<id>`. `meeting.action_item_created@1` is the contract the Tasks module consumes to
turn action items into tasks — Calendar never calls Tasks directly. Exactly one event is written per action item.

## Port

`CalendarPort.events_between(conn, workspace_id, viewer_id, start, end, limit=50)` — visible events overlapping a window.

## Links, search, purge

Linkable type `event` (path `calendar?event=<id>`), search provider over title/location/description,
`on_purge` deletes all calendar rows for the workspace.

## Frontend

Page `/w/[ws]/calendar?view=month|week|agenda&date=YYYY-MM-DD&event=<id>` (Alt+←/→ to page), create/edit dialog,
event drawer (attendees, agenda, action items, linked items, activity). Widgets `calendar.today`,
`calendar.upcoming`; project tab `calendar`; *My Day* section; quick capture (“Meeting with Ravi tomorrow 3pm”,
“Dentist on 12 Dec 10:30” → “Event: Dentist · Sat 12 Dec 10:30”).
