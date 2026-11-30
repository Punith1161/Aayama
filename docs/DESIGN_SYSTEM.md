# Design system

Sources: `apps/web/src/app/globals.css` (tokens), `packages/ui/src` (`@aayama/ui` primitives),
`apps/web/src/sdk/components.tsx` (platform components exported through `@aayama/sdk`). Stack: Tailwind
CSS v4, Radix primitives, class-variance-authority, lucide-react icons, Framer Motion, sonner toasts.

**Rule:** components use CSS variables (`bg-[var(--surface)]`, `text-[var(--muted)]`), never raw colours.
The only literal colours in code are the Google logo, `themeColor` in `app/layout.tsx` and the app icon (`app/icon.svg`); the mascot uses `--kiri-*` tokens.

## 1. Colour tokens

Theme selection: `data-theme="light" | "dark"` on `<html>` (from `useUi().theme`, persisted in
localStorage as `aayama.ui`), else `prefers-color-scheme`. Tailwind's `dark:` variant targets
`[data-theme="dark"]`.

| Token | Light | Dark | Use |
|---|---|---|---|
| `--bg` | `#f6f8f9` | `#0b1115` | page background |
| `--surface` | `#ffffff` | `#11191f` | cards, panels, inputs, sidebar |
| `--surface-2` | `#eff3f5` | `#18232a` | hover, skeletons |
| `--surface-3` | `#e2e8ec` | `#223039` | pressed |
| `--fg` | `#0e1a22` | `#e6edf1` | primary text |
| `--fg-2` | `#364652` | `#bac6ce` | secondary text, nav items |
| `--muted` | `#5b6975` | `#8b9aa5` | captions, placeholders, icons (≥ 4.5:1 on `--surface-2`) |
| `--border` | `#e2e7eb` | `#1f2b33` | default borders, dividers |
| `--border-strong` | `#c6d0d7` | `#33434e` | inputs, checkbox, switch off, dashed drop targets |
| `--overlay` | `rgb(9 18 24/.45)` | `rgb(0 0 0/.6)` | dialog / palette / tour backdrop |
| `--accent` | `#0a6c88` | `#3fb5d6` | primary actions, active states (kingfisher teal) |
| `--accent-hover` | `#085a72` | `#62c6e2` | primary hover |
| `--accent-strong` | `#064a5e` | `#a9e2f2` | text on `--accent-soft` (active nav) |
| `--accent-soft` | `#e2f1f6` | `#0f2e3a` | selection, active nav, accent badges |
| `--accent-fg` | `#ffffff` | `#04161d` | text on `--accent` (5.98:1 / 7.7:1) |
| `--ring` / `--ring-soft` | `#1588ab` / 22 % | `#62c6e2` / 25 % | focus ring / input focus halo |
| `--highlight` / `--highlight-strong` / `--highlight-soft` | `#e07a2c` / `#9c4a0e` / `#fdefe2` | `#f2994e` / `#f7b882` / `#3a2513` | warm amber, **sparingly**: unread dot, "new", celebration, `Badge tone="highlight"`. `--highlight` is decorative (3:1); text uses `-strong` |
| `--success` / `--success-soft` | `#13753c` / `#dff5e7` | `#4cc87e` / `#12301f` | success text / background |
| `--warning` / `--warning-soft` | `#a8520a` / `#fdf1dc` | `#f2b544` / `#35280c` | warnings, archived banner |
| `--danger` / `--danger-soft` | `#bf2b27` / `#fde6e4` | `#f2706a` / `#3b1716` | destructive, errors |
| `--danger-hover` / `--danger-fg` | `#a52420` / `#ffffff` | `#f58b86` / `#1c0706` | danger button hover / text on `--danger` |
| `--kiri-*` | see globals.css | see globals.css | mascot illustration only (back, back-deep, crest, belly, throat, beak, eye, feet, perch) |

### Role colours (always with a text label)

| Token | Value (light) | Roles mapped by `RoleChip` |
|---|---|---|
| `--role-owner` | `#7c3aed` | owner |
| `--role-admin` | `#2563eb` | admin, manager, lead |
| `--role-member` | `#0f766e` | member, editor, contributor |
| `--role-guest` | `#a16207` | guest |

Dark mode brightens them: owner `#a78bfa`, admin `#6ea8fe`, member `#2dc7b4`, guest `#e0b23a`.
| `--muted` | — | viewer, unknown |

`RoleChip` renders a dot + the role name (capitalised) on a 10 % tint with a 35 % border, so the role is
readable without colour (§18). Role tokens are not redefined for dark mode; check contrast of the tinted
chips on `--surface` in dark mode (open item).

## 2. Typography

- Family: `--font-sans` = `"Inter"` (only if installed locally), then the system UI stack; antialiased, base
  14px. No web fonts are fetched (build works offline). Tables, `time`, `kbd` and `[data-numeric]` use tabular
  figures.
- Scale in use (Tailwind): page title `h1 text-xl font-semibold tracking-tight` (`PageHeader`), dialog title
  `text-lg font-semibold`, card/widget title `text-sm font-semibold`, body `text-sm`, captions `text-xs`,
  marketing hero `text-4xl`.

## 3. Spacing, radius, shadow, layout

| Token | Value | Use |
|---|---|---|
| `--radius-sm` | 6px | small chips |
| `--radius-md` | 8px | buttons, inputs, menus |
| `--radius-lg` | 12px | cards, menus, popovers, empty states, drop placeholders |
| `--radius-xl` | 16px | dialogs, command palette, tour card |
| `--shadow-xs` | `0 1px 2px rgb(16 32 44/.05)` | cards, buttons, inputs |
| `--shadow-sm` | `0 1px 3px …/.06, 0 1px 2px …/.04` | raised chips, switch thumb |
| `--shadow-md` | `0 4px 12px -2px …/.08, 0 2px 4px …/.04` | login card, tooltips |
| `--shadow-lg` | `0 16px 40px -12px …/.22, 0 4px 10px …/.06` (dark: black `/.7`) | dialogs, menus, popovers, tour |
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
`ActivityFeed`, `CommentThread`, `Kiri`, `KiriEmpty`. Every view designs four states: loading
(`LoadingRows`), empty (`KiriEmpty`/`EmptyState` with one next action), error (`ErrorState` with retry),
no permission (neutral "Not available with your role" tile for widgets).

## 5. Motion

| Where | Behaviour | Reduced motion |
|---|---|---|
| Dashboard widgets | `transform 280ms var(--ease-spring)` when a widget settles; none while dragging/resizing | transitions off; `useCSSTransforms` disabled |
| Edit mode | 12-column guide (accent 10 % lines) fades in; placeholder is a dashed accent outline | instant |
| Widgets drawer | Framer Motion slide-in (x 24 → 0) + fade | opacity only |
| Buttons | `active:scale-[0.98]` | `motion-reduce:active:scale-100` |
| Switch, ProgressBar, sidebar collapse, tour highlight | short CSS transitions | `motion-reduce:transition-none` |
| Kiri (mascot, export `Kiri`) | 4 s bob, blink, head tilt (waiting), wing flap + sparkles (high-five) | `prefers-reduced-motion: no-preference` only |
| Global | `@media (prefers-reduced-motion: reduce)` forces all animations/transitions to 0.01 ms | — |

Onboarding animations (§18: progress bar, card lift, path check, join-code pulse) are _planned_ with the
onboarding route.

## 6. Kiri usage rules

- The mascot is Kiri, an original flat kingfisher SVG (still exported as `Kiri` until the rename), `role="img"`, `aria-label="Kiri the kingfisher"`, moods
  `happy`, `waiting`, `high-five`.
- Kiri is **optional**: `useUi().kiriEnabled` (persisted). `KiriEmpty` falls back to the icon when off.
- Appears in: login and loading screens, empty states (`KiriEmpty`, e.g. "No projects yet — Kiri is
  waiting for your first one"), the three-stop tour (`components/shell/tour.tsx`: workspace switcher →
  quick capture → command palette; Escape or Skip ends it). Join-success high-five is _planned_ with
  `/join`.
- Never use Kiri to convey information that is not also in text; never animate Kiri outside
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
