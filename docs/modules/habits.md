# Habits (`habits`)

Habits with streaks, water, reading and learning goals. **Personal workspaces only.**
Schema `habits`; migration `20261214000000_habits_init.sql`.

## Tables

`habits` (name, icon, color, cadence `daily|weekly`, target_per_period, archived_at), `habit_logs` (habit_id,
log_date, count; unique habit+date), `habit_milestones` (dedupes milestone events per streak run), `water_logs`
(one row per day, ml), `settings` (water_goal_ml, default 2000), `books` (title, author, total_pages, status
`reading|finished|want`), `reading_sessions` (book_id, read_on, pages), `learning_goals` (title, target_date,
progress_percent 0..100, notes). All workspace-scoped; reads filter with `core.can_read_entity(workspace_id, null, viewer)`.

## Streak rules (`backend/domain.py`, unit-tested)

* **Daily** — a day counts when its count ≥ `target_per_period` (times per day). Unit: days.
* **Weekly** — an ISO week (Mon–Sun) counts when ≥ `target_per_period` distinct days have a check-in. Unit: weeks.
* The current streak may end in the current period or the previous one (today/this week is still in progress).
* Best streak = longest run of completed periods (future-dated logs ignored).
* Milestones 7, 30, 100 (in the habit's unit) emit once per streak run.

## Permissions

`habit.read` (viewer), `habit.create`, `habit.update` (editor), `habit.delete` (editor).

## Routes (under `/api/v1/workspaces/{ws}`)

| Method | Path | Notes |
|---|---|---|
| GET | `/habits?days=30&today=YYYY-MM-DD&archived=false` | habits with logs in the window, streaks, `due_today` |
| POST / PATCH / DELETE | `/habits[/{id}]` | PATCH `{archived: true}` archives; DELETE is audited |
| PUT | `/habits/{id}/check-ins/{date}` | body `{count}` optional; idempotent per day → `{habit, created, milestones}` |
| DELETE | `/habits/{id}/check-ins/{date}` | undo |
| GET / POST | `/habits/water` | POST `{ml (±delta), log_date?}`, clamped at 0 |
| PUT | `/habits/settings` | `{water_goal_ml}` |
| GET / POST | `/habits/books` | |
| PATCH / DELETE | `/habits/books/{id}` | |
| POST | `/habits/books/{id}/sessions`, `/habits/books/current/sessions` | `{pages, read_on?}`; finishes the book at total pages |
| GET / POST / PATCH / DELETE | `/habits/learning-goals[/{id}]` | |

`today` (client local date) is accepted within ±1 day of the workspace's date; otherwise the workspace timezone wins.

## Events

* `habit.checked_in@1` — `{habit_id, name, title, log_date, count, current_streak, streak_unit, path: "habits?habit=<id>"}`;
  only when a new day is checked in (repeats are no-ops).
* `habit.streak_milestone@1` — `{habit_id, name, title, milestone, unit, streak_start, path}`.

## Frontend

Page `habits`: 7/30-day check-in grid with optimistic toggles (rollback on error), current/best streaks, water
tracker (+250 ml, progress to goal, 7-day bars), reading list with progress and page logging, learning goals.
Widgets `habits.today`, `habits.streaks`, `habits.water`, `habits.reading`. `Today`: habits due today with checkboxes.
Quick capture: “drank 500ml”, “read 20 pages”, “did workout” (matches a habit name).
