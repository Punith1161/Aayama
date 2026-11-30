# Design system

Sources: `apps/web/src/app/globals.css` (tokens), `packages/ui/src` (`@aayama/ui` primitives),
`apps/web/src/sdk/components.tsx` (platform components exported through `@aayama/sdk`). Stack: Tailwind
CSS v4, Radix primitives, class-variance-authority, lucide-react icons, Framer Motion, sonner toasts.

**Rule:** components use CSS variables (`bg-[var(--surface)]`, `text-[var(--muted)]`), never raw colours.
The only literal colours in code are Pico's illustration fills and the Google logo.

## 1. Colour tokens

Theme selection: `data-theme="light" | "dark"` on `<html>` (from `useUi().theme`, persisted in
localStorage as `aayama.ui`), else `prefers-color-scheme`. Tailwind's `dark:` variant targets
`[data-theme="dark"]`.

| Token | Light | Dark | Use |
|---|---|---|---|
| `--bg` | `#f7f7f5` | `#111110` | page background |
| `--surface` | `#ffffff` | `#191918` | cards, panels, inputs |
| `--surface-2` | `#f1f1ee` | `#222220` | hover, secondary buttons, skeletons |
| `--surface-3` | `#e6e6e1` | `#2c2c2a` | pressed, switch off |
| `--fg` | `#1c1c1a` | `#ededea` | primary text |
| `--fg-2` | `#45453f` | `#c8c8c2` | secondary text, nav items |
| `--muted` | `#6b6b63` | `#9a9a92` | captions, placeholders, icons |
| `--border` | `#e3e3de` | `#2e2e2b` | default borders, dividers |
| `--border-strong` | `#c9c9c1` | `#46463f` | checkbox, dashed drop targets |
| `--accent` | `#5046e5` | `#7c74ff` | primary actions, active states |
| `--accent-hover` | `#4338ca` | `#918bff` | primary hover |
| `--accent-strong` | `#3730a3` | `#c7c3ff` | text on `--accent-soft` |
| `--accent-soft` | `#eceafe` | `#25224a` | selection, accent badges |
| `--accent-fg` | `#ffffff` | `#0b0a1f` | text on `--accent` |
| `--ring` | `#6d64f0` | `#8f88ff` | focus ring |
| `--success` / `--success-soft` | `#15803d` / `#dcfce7` | `#4ade80` / `#12301c` | success text / background |
| `--warning` / `--warning-soft` | `#b45309` / `#fef3c7` | `#fbbf24` / `#36280a` | warnings, archived banner |
| `--danger` / `--danger-soft` | `#dc2626` / `#fee2e2` | `#f87171` / `#3b1414` | destructive, errors |

### Role colours (always with a text label)

| Token | Value (both themes) | Roles mapped by `RoleChip` |
|---|---|---|
| `--role-owner` | `#7c3aed` | owner |
| `--role-admin` | `#2563eb` | admin, manager, lead |
| `--role-member` | `#0f766e` | member, editor, contributor |
| `--role-guest` | `#a16207` | guest |
| `--muted` | — | viewer, unknown |

`RoleChip` renders a dot + the role name (capitalised) on a 10 % tint with a 35 % border, so the role is
readable without colour (§18). Role tokens are not redefined for dark mode; check contrast of the tinted
chips on `--surface` in dark mode (open item).

## 2. Typography

- Family: system UI stack (`ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, …`), antialiased.
  `Kbd` uses the mono stack. No web fonts are loaded.
- Scale in use (Tailwind): page title `h1 text-xl font-semibold tracking-tight` (`PageHeader`), dialog title
  `text-lg font-semibold`, card/widget title `text-sm font-semibold`, body `text-sm`, captions `text-xs`,
  marketing hero `text-4xl`.

## 3. Spacing, radius, shadow, layout

| Token | Value | Use |
|---|---|---|
| `--radius-sm` | 6px | small chips |
| `--radius-md` | 8px | buttons, inputs, menus |
| `--radius-lg` | 12px | cards, dialogs, empty states, drop placeholders |
| `--shadow-sm` | `0 1px 2px rgb(0 0 0/.04), 0 1px 1px rgb(0 0 0/.03)` | cards |
| `--shadow-lg` | `0 12px 32px -8px rgb(0 0 0/.18), 0 2px 6px rgb(0 0 0/.06)` (dark: `/.6`) | dialogs, menus, popovers, tour |
| `--sidebar-w` | 248px | sidebar |
| `--ease-spring` | `cubic-bezier(0.34, 1.56, 0.64, 1)` | widget settle |

Spacing uses the Tailwind 4px scale. Main content: `max-w-[1400px]`, `px-4 md:px-8 py-6`. Dashboard grid:
12 columns ≥ 1024px, 8 columns ≥ 640px, stacked list below; row height 56px, 16px gutters. Sidebar is
hidden below `md` (768px).

## 4. Components

### `@aayama/ui` (any module may import)

| Component | Notes |
|---|---|
| `Button` | variants `primary` (default), `secondary`, `ghost`, `outline`, `danger`, `link`; sizes `sm`, `md`, `lg`, `icon`, `icon-sm`; `loading` shows `Spinner` and sets `aria-busy`; `asChild` via Radix Slot; press scale disabled under reduced motion |
| `Card`, `CardHeader`, `CardTitle`, `CardContent` | surface + border + `--shadow-sm` |
| `Badge` | tones `neutral`, `accent`, `success`, `warning`, `danger` |
| `Skeleton` | `aria-hidden`, pulse disabled under reduced motion |
| `Avatar` | image or initials on a hue derived from the name; `role="img"` + `aria-label` |
| `EmptyState` | icon, title, description, one action |
| `ProgressBar` | `role="progressbar"` with `aria-valuenow`, needs `label` |
| `Kbd` | keyboard hint |
| `Input`, `Textarea`, `NativeSelect`, `Label` | shared field style; `aria-invalid` turns border red |
| `Field` | label + control + hint/error; wires `id`, `aria-describedby`, `aria-invalid`; error has `role="alert"` |
| `Dialog`, `DialogContent` (requires `title`), `DialogFooter` | Radix; description falls back to sr-only title |
| `DropdownMenu*`, `Popover*`, `Tabs*`, `Switch`, `Checkbox`, `Tooltip` (+ `TooltipProvider`) | Radix wrappers with token styling |
| `cn` | `clsx` + `tailwind-merge` |

### `@aayama/sdk` components (§9.4)

`Icon` (named lucide icons, `ICONS` map), `PageHeader`, `ErrorState`, `LoadingRows`, `OwnerAvatar`,
`MemberStack` (max 4 + count), `RoleChip`, `EntityChip`, `EntityPicker`, `LinkedItemsPanel`,
`ActivityFeed`, `CommentThread`, `Pico`, `PicoEmpty`. Every view designs four states: loading
(`LoadingRows`), empty (`PicoEmpty`/`EmptyState` with one next action), error (`ErrorState` with retry),
no permission (neutral "Not available with your role" tile for widgets).

## 5. Motion

| Where | Behaviour | Reduced motion |
|---|---|---|
| Dashboard widgets | `transform 280ms var(--ease-spring)` when a widget settles; none while dragging/resizing | transitions off; `useCSSTransforms` disabled |
| Edit mode | 12-column guide (accent 10 % lines) fades in; placeholder is a dashed accent outline | instant |
| Widgets drawer | Framer Motion slide-in (x 24 → 0) + fade | opacity only |
| Buttons | `active:scale-[0.98]` | `motion-reduce:active:scale-100` |
| Switch, ProgressBar, sidebar collapse, tour highlight | short CSS transitions | `motion-reduce:transition-none` |
| Pico | 3 s bob | `motion-safe:` only |
| Global | `@media (prefers-reduced-motion: reduce)` forces all animations/transitions to 0.01 ms | — |

Onboarding animations (§18: progress bar, card lift, path check, join-code pulse) are _planned_ with the
onboarding route.

## 6. Pico usage rules

- Pico is an original rabbit SVG (`Pico` in the SDK), `role="img"`, `aria-label="Pico the rabbit"`, moods
  `happy`, `waiting`, `high-five`.
- Pico is **optional**: `useUi().picoEnabled` (persisted). `PicoEmpty` falls back to the icon when off.
- Appears in: login and loading screens, empty states (`PicoEmpty`, e.g. "No projects yet — Pico is
  waiting for your first one"), the three-stop tour (`components/shell/tour.tsx`: workspace switcher →
  quick capture → command palette; Escape or Skip ends it). Join-success high-five is _planned_ with
  `/join`.
- Never use Pico to convey information that is not also in text; never animate Pico outside
  `motion-safe`.

## 7. Accessibility checklist

- [x] Skip link to `#main` in the root layout; every page renders a `main#main`.
- [x] Visible focus: global `:focus-visible` 2px `--ring` outline; primitives add `ring-2` with offset.
- [x] Dashboard editing by keyboard: each widget has a "Move with keyboard" toggle button
      (`aria-pressed`); arrow keys move, Shift+arrows resize within min/max, Enter/Space/Escape drop;
      on phones, up/down buttons reorder. Changes are announced in an `aria-live="assertive"` region
      ("Tasks: column 3, row 1, 4 wide, 4 tall"). Undo/redo buttons have labels; 20-step history.
- [x] Widgets are `aria-label`led cards with an `h2` title; hide buttons say "Hide <title>".
- [x] Sidebar uses `aria-current="page"`; collapsed items have tooltips.
- [x] Tour is `role="dialog" aria-modal`, focuses its heading, body text is `aria-live="polite"`.
- [x] Notifications list is `aria-live="polite"`; ⌘K / Ctrl+K opens the command palette.
- [x] Form errors use `role="alert"` and `aria-describedby`.
- [x] Role chips and status badges carry text, not colour alone.
- [ ] Focus moved to each onboarding step heading + `aria-live` progress (§2) — onboarding not built.
- [ ] axe in CI and Playwright keyboard tests (§21) — not configured.
- [ ] Contrast audit of role chips and `--muted` on `--surface-2` in dark mode.
- [ ] Responsive check at 360 / 768 / 1440 px for every new view (DoD §22).
