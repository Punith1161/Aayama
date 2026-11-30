"use client";
/* Shared UI contracts. Any module may use these without importing another module. */
import * as React from "react";
import Link from "next/link";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { formatDistanceToNow } from "date-fns";
import { animate, motion, useMotionValue, useReducedMotion, useTransform } from "framer-motion";
import {
  Activity, AlarmClock, Archive, BadgeIndianRupee, Banknote, BookOpen, Box, Briefcase, Calendar, CalendarDays,
  Check, CheckSquare, Circle, ClipboardList, Clock, CreditCard, Droplets, FileText, Folder, FolderKanban, Home,
  Inbox, LayoutDashboard, Link2, ListChecks, Mail, MessageSquare, Milestone, NotebookPen, PenTool, Plus,
  OctagonAlert, Receipt, Search, Settings, Sparkles, Target, Timer, Trash2, Users, Wallet, Workflow, X, Zap,
} from "lucide-react";
import { Avatar, Badge, Button, EmptyState, Popover, PopoverContent, PopoverTrigger, Skeleton, Textarea, cn } from "@aayama/ui";
import { api } from "./api";
import { describeError, signInHref } from "./errors";
import type { EntitySummary, PersonRef, WorkspaceInfo } from "./types";
import { useWsHref } from "./hooks";
import { useCelebration, useUi } from "./ui-store";

// ------------------------------------------------------------------ icons
export const ICONS: Record<string, React.ComponentType<{ className?: string; "aria-hidden"?: boolean }>> = {
  activity: Activity, alarm: AlarmClock, archive: Archive, rupee: BadgeIndianRupee, banknote: Banknote,
  book: BookOpen, box: Box, briefcase: Briefcase, calendar: Calendar, "calendar-days": CalendarDays, check: Check,
  "check-square": CheckSquare, circle: Circle, clipboard: ClipboardList, clock: Clock, "credit-card": CreditCard,
  droplets: Droplets, "file-text": FileText, folder: Folder, "folder-kanban": FolderKanban, home: Home, inbox: Inbox,
  dashboard: LayoutDashboard, link: Link2, "list-checks": ListChecks, mail: Mail, message: MessageSquare,
  milestone: Milestone, notebook: NotebookPen, "pen-tool": PenTool, plus: Plus, receipt: Receipt, search: Search,
  settings: Settings, sparkles: Sparkles, target: Target, timer: Timer, trash: Trash2, users: Users, wallet: Wallet,
  workflow: Workflow, zap: Zap, "octagon-alert": OctagonAlert,
};

export function Icon({ name, className }: { name?: string; className?: string }) {
  const C = (name && ICONS[name]) || Circle;
  return <C className={cn("size-4", className)} aria-hidden />;
}

// ------------------------------------------------------------------ page chrome
export function PageHeader({ title, description, actions, icon }: { title: string; description?: string; actions?: React.ReactNode; icon?: string }) {
  return (
    <header className="mb-6 flex flex-wrap items-start justify-between gap-x-4 gap-y-3">
      <div className="flex min-w-0 flex-[1_1_16rem] items-start gap-3">
        {icon && <span className="mt-0.5 inline-flex size-8 shrink-0 items-center justify-center rounded-[var(--radius-md)] border border-[color-mix(in_srgb,var(--accent)_18%,transparent)] bg-[var(--accent-soft)] text-[var(--accent)]"><Icon name={icon} /></span>}
        <div className="min-w-0">
          <h1 title={title} className="line-clamp-2 text-xl font-semibold leading-tight tracking-[-0.018em] text-[var(--fg)] outline-none [overflow-wrap:anywhere]" tabIndex={-1}>{title}</h1>
          {description && <p title={description} className="mt-1 line-clamp-2 max-w-prose text-sm text-[var(--muted)] [overflow-wrap:anywhere]">{description}</p>}
        </div>
      </div>
      {actions && <div className="flex max-w-full flex-wrap items-center gap-2">{actions}</div>}
    </header>
  );
}

/**
 * Section heading inside a page: an accent bar on the left edge, a single-line (truncating) title,
 * optional muted count/description and right-aligned actions. `as` picks the heading level.
 */
export function SectionHeader({ title, description, actions, icon, as: H = "h2", className, id }: {
  title: React.ReactNode; description?: React.ReactNode; actions?: React.ReactNode; icon?: string;
  as?: "h2" | "h3"; className?: string; id?: string;
}) {
  return (
    <div className={cn("mb-3 flex min-w-0 items-center justify-between gap-3", className)}>
      <div className="flex min-w-0 items-baseline gap-2">
        <H id={id} title={typeof title === "string" ? title : undefined}
          className="aay-section-title min-w-0 text-sm font-semibold tracking-[-0.005em] text-[var(--fg)]">
          {icon && <Icon name={icon} className="shrink-0 text-[var(--accent)]" />}
          <span className="min-w-0 truncate">{title}</span>
        </H>
        {description && <span className="max-w-[40%] shrink-0 truncate text-xs text-[var(--muted)]">{description}</span>}
      </div>
      {actions && <div className="flex shrink-0 items-center gap-2">{actions}</div>}
    </div>
  );
}

/**
 * Inline error for a failed query/mutation. Title, copy and next step come from describeError (sdk/errors.ts):
 * offline/502 → Retry, 401 → Sign in again (returns here), 403/404 → no retry, 409/412 → Reload,
 * 413 → the size limit, 422 → field messages, 429 → countdown before Retry.
 */
export function ErrorState({ error, retry, title, className }: { error: unknown; retry?: () => void; title?: string; className?: string }) {
  const d = describeError(error);
  const kiri = useUi((s) => s.kiriEnabled);
  const [wait, setWait] = React.useState(d.retryAfter ?? 0);
  React.useEffect(() => {
    if (!d.retryAfter) return;
    const started = Date.now();
    setWait(d.retryAfter);
    const id = window.setInterval(() => {
      const left = Math.max(0, d.retryAfter! - Math.floor((Date.now() - started) / 1000));
      setWait(left);
      if (!left) window.clearInterval(id);
    }, 1000);
    return () => window.clearInterval(id);
  }, [d.retryAfter, error]);

  const status = d.status;
  let action: React.ReactNode = null;
  if (status === 401) {
    action = (
      <Button size="sm" onClick={() => window.location.assign(signInHref(window.location.pathname + window.location.search))}>
        Sign in again
      </Button>
    );
  } else if (status === 409 || status === 412) {
    action = <Button variant="secondary" size="sm" onClick={retry ?? (() => window.location.reload())}>Reload</Button>;
  } else if (retry && ![403, 404, 413].includes(status)) {
    action = (
      <Button variant="secondary" size="sm" onClick={retry} disabled={wait > 0}>
        {wait > 0 ? `Try again in ${wait}s` : "Try again"}
      </Button>
    );
  }
  const description = status === 429 && wait === 0 ? "You can try again now." : d.description;
  return (
    <div role="status" className={className}>
      <EmptyState
        icon={kiri ? <Kiri size={56} mood={d.mood} /> : undefined}
        title={title ?? (d.code === "unknown" ? "Couldn't load this" : d.title)}
        description={description}
        action={(action || d.details.length || d.requestId) ? (
          <div className="grid justify-items-center gap-3">
            {d.details.length > 0 && (
              <ul className="list-disc pl-5 text-left text-sm text-[var(--fg-2)]">
                {d.details.map((x) => <li key={x}>{x}</li>)}
              </ul>
            )}
            {action}
            {d.requestId && status >= 500 && <p className="font-mono text-[11px] text-[var(--muted)]">Reference: {d.requestId}</p>}
          </div>
        ) : undefined}
      />
    </div>
  );
}

export function LoadingRows({ rows = 4 }: { rows?: number }) {
  return (
    <div className="grid gap-2" aria-busy="true" aria-label="Loading">
      {Array.from({ length: rows }).map((_, i) => <Skeleton key={i} className="h-10 w-full" />)}
    </div>
  );
}

// ------------------------------------------------------------------ people
export function OwnerAvatar({ person, size = 24, showName }: { person: PersonRef; size?: number; showName?: boolean }) {
  return (
    <span className="inline-flex min-w-0 max-w-full items-center gap-1.5">
      <Avatar name={person.display_name || person.email || "?"} src={person.avatar_url} size={size} />
      {showName && <span className="min-w-0 truncate text-sm" title={person.display_name}>{person.display_name}</span>}
      <span className="sr-only">Owner: {person.display_name}</span>
    </span>
  );
}

export function MemberStack({ members, total, max = 4, size = 24 }: { members: PersonRef[]; total?: number; max?: number; size?: number }) {
  const shown = members.slice(0, max);
  const extra = (total ?? members.length) - shown.length;
  return (
    <span className="flex -space-x-1.5" aria-label={`${total ?? members.length} members`}>
      {shown.map((m) => <Avatar key={m.id} name={m.display_name} src={m.avatar_url} size={size} ring />)}
      {extra > 0 && (
        <span className="inline-flex items-center justify-center rounded-full bg-[var(--surface-3)] text-[10px] font-semibold ring-2 ring-[var(--surface)]" style={{ width: size, height: size }}>
          +{extra}
        </span>
      )}
    </span>
  );
}

const ROLE_STYLE: Record<string, string> = {
  owner: "var(--role-owner)", admin: "var(--role-admin)", member: "var(--role-member)", guest: "var(--role-guest)",
  manager: "var(--role-admin)", editor: "var(--role-member)", viewer: "var(--muted)",
  lead: "var(--role-admin)", contributor: "var(--role-member)",
};

/** Role chip: colour AND text, never colour alone. */
export function RoleChip({ role }: { role: string }) {
  const c = ROLE_STYLE[role] ?? "var(--muted)";
  return (
    <span className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full border px-2 py-0.5 text-xs font-medium capitalize"
      style={{ color: c, borderColor: `color-mix(in srgb, ${c} 35%, transparent)`, background: `color-mix(in srgb, ${c} 10%, transparent)` }}>
      <span className="size-1.5 rounded-full" style={{ background: c }} aria-hidden />
      {role}
    </span>
  );
}

// ------------------------------------------------------------------ entities
export function EntityChip({ entity, onRemove }: { entity: EntitySummary; onRemove?: () => void }) {
  const href = useWsHref();
  return (
    <span className="inline-flex min-w-0 max-w-full items-center gap-1.5 rounded-[var(--radius-sm)] border border-[var(--border)] bg-[var(--surface)] px-2 py-1 text-sm shadow-[var(--shadow-xs)] transition-colors hover:border-[color-mix(in_srgb,var(--accent)_35%,var(--border))]">
      <Icon name={entity.icon} className="shrink-0 text-[var(--muted)]" />
      <Link className="min-w-0 truncate hover:underline" href={href(entity.path)} title={entity.title}>{entity.title}</Link>
      <span className="shrink-0 whitespace-nowrap text-xs capitalize text-[var(--muted)]">{entity.type.replace("_", " ")}</span>
      {onRemove && (
        <button onClick={onRemove} className="shrink-0 rounded p-0.5 text-[var(--muted)] hover:bg-[var(--surface-2)]" aria-label={`Remove link to ${entity.title}`}>
          <X className="size-3" />
        </button>
      )}
    </span>
  );
}

/** Search any linkable entity across modules: `<EntityPicker types={['task','meeting']} />`. */
export function EntityPicker({ workspace, types, onPick, trigger, exclude }: {
  workspace: WorkspaceInfo; types?: string[]; onPick: (e: EntitySummary) => void; trigger?: React.ReactNode; exclude?: string[];
}) {
  const [open, setOpen] = React.useState(false);
  const [q, setQ] = React.useState("");
  const { data, isFetching } = useQuery({
    queryKey: ["workspace", workspace.id, "search", q, types],
    queryFn: () => api.get<EntitySummary[]>("/search", { query: { q, workspace_id: workspace.id, types, limit: 15 } }),
    enabled: open && q.trim().length > 0,
  });
  const results = (data ?? []).filter((r) => !exclude?.includes(r.id));
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>{trigger ?? <Button variant="secondary" size="sm"><Link2 /> Link item</Button>}</PopoverTrigger>
      <PopoverContent className="w-80 p-2">
        <label className="sr-only" htmlFor="entity-picker-q">Search items to link</label>
        <input id="entity-picker-q" autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder={`Search ${types?.join(", ") ?? "anything"}…`}
          className="mb-2 h-8 w-full rounded-md border border-[var(--border)] bg-[var(--surface)] px-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]" />
        <ul role="listbox" aria-label="Results" className="max-h-64 overflow-y-auto">
          {isFetching && <li className="px-2 py-1 text-sm text-[var(--muted)]">Searching…</li>}
          {!isFetching && q && results.length === 0 && <li className="px-2 py-1 text-sm text-[var(--muted)]">No matches</li>}
          {results.map((r) => (
            <li key={`${r.type}:${r.id}`} role="option" aria-selected={false}>
              <button className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-sm hover:bg-[var(--surface-2)] focus-visible:bg-[var(--surface-2)] focus-visible:outline-none"
                onClick={() => { onPick(r); setOpen(false); setQ(""); }}>
                <Icon name={r.icon} className="shrink-0 text-[var(--muted)]" />
                <span className="min-w-0 flex-1 truncate" title={r.title}>{r.title}</span>
                <Badge className="shrink-0 capitalize">{r.type.replace("_", " ")}</Badge>
              </button>
            </li>
          ))}
        </ul>
      </PopoverContent>
    </Popover>
  );
}

interface LinkRow { id: string; relation: string; direction: "outgoing" | "incoming"; entity: EntitySummary }
const RELATION_LABEL: Record<string, string> = {
  relates_to: "Related", blocks: "Blocks", derived_from: "Derived from", attached_to: "Attached to", scheduled_for: "Scheduled for",
};

/** Linked items for any entity: `<LinkedItemsPanel workspace={ws} entity={{type:'task', id}} />`. */
export function LinkedItemsPanel({ workspace, entity, canEdit = true }: { workspace: WorkspaceInfo; entity: { type: string; id: string }; canEdit?: boolean }) {
  const qc = useQueryClient();
  const key = ["workspace", workspace.id, "links", entity.type, entity.id];
  const { data, isLoading, error, refetch } = useQuery({
    queryKey: key,
    queryFn: () => api.get<LinkRow[]>(`/workspaces/${workspace.id}/links`, { query: { entity_type: entity.type, entity_id: entity.id } }),
  });
  const add = useMutation({
    mutationFn: ({ target, relation }: { target: EntitySummary; relation: string }) =>
      api.post(`/workspaces/${workspace.id}/links`, { source_type: entity.type, source_id: entity.id, target_type: target.type, target_id: target.id, relation }),
    onSuccess: () => qc.invalidateQueries({ queryKey: key }),
  });
  const remove = useMutation({
    mutationFn: (id: string) => api.del(`/workspaces/${workspace.id}/links/${id}`),
    onMutate: async (id) => {
      await qc.cancelQueries({ queryKey: key });
      const prev = qc.getQueryData<LinkRow[]>(key);
      qc.setQueryData<LinkRow[]>(key, (rows) => rows?.filter((r) => r.id !== id));
      return { prev };
    },
    onError: (_e, _id, ctx) => ctx?.prev && qc.setQueryData(key, ctx.prev),
    onSettled: () => qc.invalidateQueries({ queryKey: key }),
  });
  const [relation, setRelation] = React.useState("relates_to");
  return (
    <section aria-labelledby={`links-${entity.id}`} className="grid gap-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 id={`links-${entity.id}`} className="text-sm font-semibold">Linked items</h3>
        {canEdit && (
          <div className="flex shrink-0 items-center gap-1">
            <label className="sr-only" htmlFor={`rel-${entity.id}`}>Relation</label>
            <select id={`rel-${entity.id}`} value={relation} onChange={(e) => setRelation(e.target.value)}
              className="h-8 rounded-md border border-[var(--border)] bg-[var(--surface)] px-1 text-xs">
              {Object.entries(RELATION_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
            </select>
            <EntityPicker workspace={workspace} exclude={[entity.id, ...(data ?? []).map((d) => d.entity.id)]}
              onPick={(t) => add.mutate({ target: t, relation })} />
          </div>
        )}
      </div>
      {isLoading ? <LoadingRows rows={2} /> : error ? <ErrorState error={error} retry={refetch} /> :
        (data ?? []).length === 0 ? <p className="text-sm text-[var(--muted)]">No linked items yet.</p> : (
          <ul className="flex flex-wrap gap-2">
            {data!.map((l) => (
              <li key={l.id} className="flex min-w-0 max-w-full items-center gap-1">
                <span className="shrink-0 whitespace-nowrap text-xs text-[var(--muted)]">{l.direction === "incoming" && l.relation === "blocks" ? "Blocked by" : RELATION_LABEL[l.relation]}</span>
                <EntityChip entity={l.entity} onRemove={canEdit ? () => remove.mutate(l.id) : undefined} />
              </li>
            ))}
          </ul>
        )}
    </section>
  );
}

interface TimelineEntry { id: string; summary: string; actor_name: string | null; actor_avatar: string | null; occurred_at: string; icon?: string; path?: string | null }

/**
 * Activity feed. Reads the Timeline module's API (`GET /workspaces/{id}/timeline`);
 * renders nothing when Timeline is disabled, so callers never need to check.
 */
export function ActivityFeed({ workspace, scope, limit = 20 }: { workspace: WorkspaceInfo; scope?: { entity_type?: string; entity_id?: string; project_id?: string }; limit?: number }) {
  const enabled = workspace.modules.includes("timeline");
  const href = useWsHref();
  const { data, isLoading } = useQuery({
    queryKey: ["workspace", workspace.id, "timeline", scope ?? {}, limit],
    queryFn: () => api.get<{ items: TimelineEntry[] }>(`/workspaces/${workspace.id}/timeline`, { query: { ...scope, limit } }),
    enabled,
  });
  if (!enabled) return null;
  if (isLoading) return <LoadingRows rows={3} />;
  const items = data?.items ?? [];
  if (!items.length) return <p className="text-sm text-[var(--muted)]">No activity yet.</p>;
  return (
    <ol className="grid gap-3" aria-label="Activity">
      {items.map((e) => (
        <li key={e.id} className="flex min-w-0 gap-2 text-sm">
          <Avatar name={e.actor_name ?? "System"} src={e.actor_avatar} size={22} />
          <div className="min-w-0 flex-1">
            <p className="line-clamp-3 leading-snug [overflow-wrap:anywhere]">
              <span className="font-medium">{e.actor_name ?? "Aayama"}</span>{" "}
              {e.path ? <Link href={href(e.path)} className="hover:underline">{e.summary}</Link> : e.summary}
            </p>
            <time className="text-xs text-[var(--muted)]" dateTime={e.occurred_at}>{formatDistanceToNow(new Date(e.occurred_at), { addSuffix: true })}</time>
          </div>
        </li>
      ))}
    </ol>
  );
}

export interface CommentItem { id: string; body: string; author: PersonRef; created_at: string }

/** Generic comment thread; the owning module supplies the endpoint. */
export function CommentThread({ queryKey, endpoint, canComment = true }: { queryKey: readonly unknown[]; endpoint: string; canComment?: boolean }) {
  const qc = useQueryClient();
  const [body, setBody] = React.useState("");
  const { data, isLoading } = useQuery({ queryKey, queryFn: () => api.get<CommentItem[]>(endpoint) });
  const post = useMutation({
    mutationFn: (text: string) => api.post(endpoint, { body: text }),
    onSuccess: () => { setBody(""); qc.invalidateQueries({ queryKey }); },
  });
  return (
    <section className="grid gap-3" aria-label="Comments">
      {isLoading ? <LoadingRows rows={2} /> : (data ?? []).map((c) => (
        <article key={c.id} className="flex gap-2">
          <Avatar name={c.author.display_name} src={c.author.avatar_url} size={24} />
          <div className="min-w-0 flex-1 rounded-md bg-[var(--surface-2)] px-3 py-2">
            <p className="truncate text-xs text-[var(--muted)]"><span className="font-medium text-[var(--fg)]">{c.author.display_name}</span> · {formatDistanceToNow(new Date(c.created_at), { addSuffix: true })}</p>
            <p className="whitespace-pre-wrap text-sm [overflow-wrap:anywhere]">{c.body}</p>
          </div>
        </article>
      ))}
      {canComment && (
        <form className="grid gap-2" onSubmit={(e) => { e.preventDefault(); if (body.trim()) post.mutate(body.trim()); }}>
          <label htmlFor={`comment-${String(queryKey.at(-1))}`} className="sr-only">Add a comment</label>
          <Textarea id={`comment-${String(queryKey.at(-1))}`} value={body} onChange={(e) => setBody(e.target.value)} placeholder="Write a comment…" rows={2} />
          <div className="flex justify-end"><Button size="sm" type="submit" loading={post.isPending} disabled={!body.trim()}>Comment</Button></div>
        </form>
      )}
    </section>
  );
}

// ------------------------------------------------------------------ Kiri, the optional mascot
// Kiri is a kingfisher: flat, geometric, coloured only through the --kiri-* tokens (globals.css) so it
// follows light/dark themes. Idle motion (bob, blink, head tilt, wing beat) lives in globals.css and runs
// only under `prefers-reduced-motion: no-preference`; with Kiri switched off (`useUi().kiriEnabled`) the
// root carries data-kiri="off" and every mascot animation stops. Flights use framer-motion, transforms only.

export type KiriMood = "happy" | "waiting" | "high-five" | "flying" | "landing" | "thinking" | "success";

function Sparkle({ x, y, r = 4, delay = 0 }: { x: number; y: number; r?: number; delay?: number }) {
  const k = r * 0.3;
  return (
    <path className="kiri-part kiri-twinkle" style={{ animationDelay: `${delay}ms` }} fill="var(--highlight)"
      d={`M${x} ${y - r}L${x + k} ${y - k}L${x + r} ${y}L${x + k} ${y + k}L${x} ${y + r}L${x - k} ${y + k}L${x - r} ${y}L${x - k} ${y - k}Z`} />
  );
}

/** In-flight pose, facing right: level body, far wing behind it, near wing over it, both beating from the shoulder. */
function KiriInFlight({ landing }: { landing: boolean }) {
  return (
    <g transform={landing ? "rotate(-14 60 62)" : undefined}>
      <g className={cn("kiri-part", landing ? "kiri-brake" : "kiri-glide")}>
        {/* far wing */}
        <g className={cn("kiri-part", landing ? "kiri-flutter kiri-far" : "kiri-beat kiri-far")}>
          <path d="M60 58 C59 44 57 30 52 15 C64 21 72 38 72 56 Z" fill="var(--kiri-back-deep)" />
        </g>
        {/* tail */}
        <path d="M41 61 L18 58.5 L20 71.5 L42 70 Z" fill="var(--kiri-back-deep)" />
        {/* body: amber underside, blue back */}
        <ellipse cx="59" cy="65" rx="25" ry="11" fill="var(--kiri-belly)" transform="rotate(-6 59 65)" />
        <path d="M35 67 C38 54 60 48 83 52 C79 60 61 64 35 67 Z" fill="var(--kiri-back)" />
        {/* feet: tucked in flight, lowered to land */}
        {landing
          ? <path d="M56 74 L57 84 M64 73 L66 83" stroke="var(--kiri-feet)" strokeWidth="3" strokeLinecap="round" />
          : <path d="M55 75 L48 77.5" stroke="var(--kiri-feet)" strokeWidth="3" strokeLinecap="round" />}
        {/* head */}
        <circle cx="84" cy="52" r="13" fill="var(--kiri-back)" />
        <path d="M73 45 Q83 37 94 42" stroke="var(--kiri-crest)" strokeWidth="3" fill="none" strokeLinecap="round" />
        <ellipse cx="88" cy="57.5" rx="7" ry="3.6" fill="var(--kiri-belly)" />
        <ellipse cx="76" cy="60" rx="4" ry="3" fill="var(--kiri-throat)" />
        <path d="M95 48 L118 53 L95 57 Z" fill="var(--kiri-beak)" />
        <circle cx="88.5" cy="49" r="2.9" fill="var(--kiri-eye)" />
        <circle cx="89.4" cy="48" r="0.9" fill="var(--kiri-throat)" />
        {/* near wing: leading edge highlighted */}
        <g className={cn("kiri-part", landing ? "kiri-flutter" : "kiri-beat")}>
          <path d="M50 60 C47 44 40 29 28 14 C46 18 60 34 65 57 Z" fill="var(--kiri-back)" />
          <path d="M33 16 C48 22 58 36 62 52" stroke="var(--kiri-crest)" strokeWidth="2.5" fill="none" strokeLinecap="round" />
          <path d="M40 28 L52 54" stroke="var(--kiri-back-deep)" strokeWidth="2.2" strokeLinecap="round" />
        </g>
      </g>
    </g>
  );
}

/** Kiri the kingfisher. Decorative companion; never the only carrier of information. */
export function Kiri({ size = 72, mood = "happy", className }: { size?: number; mood?: KiriMood; className?: string }) {
  const airborne = mood === "flying" || mood === "landing";
  const celebrating = mood === "high-five" || mood === "success";
  const lookingUp = mood === "waiting" || mood === "thinking";
  return (
    <svg width={size} height={size} viewBox="0 0 120 120" role="img" aria-label="Kiri the kingfisher" data-mascot="" data-kiri-mood={mood}
      className={cn("shrink-0 overflow-visible", className)}>
      {airborne ? <KiriInFlight landing={mood === "landing"} /> : (
        <>
          {/* perch */}
          <rect x="20" y="100" width="80" height="5" rx="2.5" fill="var(--kiri-perch)" />
          <g className="kiri-part kiri-bob">
            {/* tail + feet */}
            <path d="M43 84 L27 101 L37 103 L53 89 Z" fill="var(--kiri-back-deep)" />
            <path d="M55 93 v7 M63 93 v7" stroke="var(--kiri-feet)" strokeWidth="3" strokeLinecap="round" />
            {/* body: amber breast */}
            <ellipse cx="59" cy="72" rx="21" ry="24" fill="var(--kiri-belly)" />
            {/* wing: folded, or raised in celebration */}
            {celebrating ? (
              <g className="kiri-part kiri-flap">
                <path d="M46 68 C34 58 25 42 28 24 C40 30 51 44 56 62 Z" fill="var(--kiri-back)" />
                <path d="M33 34 L46 56" stroke="var(--kiri-crest)" strokeWidth="2.5" strokeLinecap="round" />
                <path d="M30 44 L40 60" stroke="var(--kiri-back-deep)" strokeWidth="2.5" strokeLinecap="round" />
              </g>
            ) : (
              <g>
                <path d="M39 60 C41 50 56 48 62 58 C66 68 60 84 46 93 C38 87 35 72 39 60 Z" fill="var(--kiri-back)" />
                <path d="M43 61 Q51 55 59 61" stroke="var(--kiri-crest)" strokeWidth="2.5" fill="none" strokeLinecap="round" />
                <path d="M45 71 Q50 79 49 87" stroke="var(--kiri-back-deep)" strokeWidth="2.5" fill="none" strokeLinecap="round" />
              </g>
            )}
            {/* head: static offset when looking up, animated tilt inside */}
            <g transform={lookingUp ? "rotate(-8 62 50)" : undefined}>
              <g className={cn("kiri-part", lookingUp && "kiri-tilt")}>
                <circle cx="64" cy="42" r="17" fill="var(--kiri-back)" />
                <path d="M51 33 Q61 23 74 28" stroke="var(--kiri-crest)" strokeWidth="3" fill="none" strokeLinecap="round" />
                <ellipse cx="70" cy="48" rx="8.5" ry="4.5" fill="var(--kiri-belly)" />
                <ellipse cx="54" cy="50" rx="4.5" ry="3.5" fill="var(--kiri-throat)" />
                <path d="M68 55 Q75 58 81 52 Q79 60 72 61 Q68 60 68 55 Z" fill="var(--kiri-throat)" />
                {/* beak */}
                <path d="M79 38 L109 44.5 L79 47.5 Z" fill="var(--kiri-beak)" />
                {/* eye: a content closed arc when celebrating, otherwise open with a gentle blink */}
                {celebrating ? (
                  <path d="M65.5 40 Q69 36 72.5 40" stroke="var(--kiri-eye)" strokeWidth="2.5" fill="none" strokeLinecap="round" />
                ) : (
                  <g className="kiri-part kiri-eye">
                    <circle cx="69" cy="39" r="3.3" fill="var(--kiri-eye)" />
                    <circle cx="70.2" cy="37.8" r="1" fill="var(--kiri-throat)" />
                  </g>
                )}
              </g>
            </g>
          </g>
        </>
      )}
      {mood === "high-five" && (
        <g aria-hidden="true">
          <Sparkle x={92} y={20} r={5} />
          <Sparkle x={106} y={31} r={3.5} delay={400} />
          <Sparkle x={80} y={10} r={3} delay={800} />
        </g>
      )}
      {mood === "success" && (
        <g aria-hidden="true">
          <g className="kiri-part kiri-pop">
            <circle cx="100" cy="20" r="9" fill="var(--success)" />
            <path d="M95.5 20.2 L98.8 23.4 L104.6 16.8" stroke="var(--kiri-throat)" strokeWidth="2.4" fill="none" strokeLinecap="round" strokeLinejoin="round" />
          </g>
          <Sparkle x={84} y={10} r={3.5} delay={300} />
          <Sparkle x={112} y={36} r={3} delay={700} />
        </g>
      )}
      {mood === "thinking" && (
        <g aria-hidden="true" fill="var(--kiri-crest)">
          <circle className="kiri-part kiri-dot" cx="88" cy="18" r="3" />
          <circle className="kiri-part kiri-dot" cx="98" cy="18" r="3" style={{ animationDelay: "160ms" }} />
          <circle className="kiri-part kiri-dot" cx="108" cy="18" r="3" style={{ animationDelay: "320ms" }} />
        </g>
      )}
    </svg>
  );
}

// ------------------------------------------------------------------ Kiri in flight
type Pt = { x: number; y: number };
const bez = (a: number, c: number, b: number, t: number) => (1 - t) * (1 - t) * a + 2 * (1 - t) * t * c + t * t * b;
const bezD = (a: number, c: number, b: number, t: number) => 2 * (1 - t) * (c - a) + 2 * t * (b - c);
const smooth = (e0: number, e1: number, v: number) => { const k = Math.min(1, Math.max(0, (v - e0) / (e1 - e0))); return k * k * (3 - 2 * k); };
const TRAIL = [0.14, 0.26, 0.38, 0.5, 0.62, 0.74, 0.86];

export interface KiriFlightProps {
  size?: number;
  /** Where the flight starts, in px relative to the resting spot (the component's own box). */
  from?: Pt;
  /** Where it ends, relative to the resting spot. Default: the resting spot itself. */
  to?: Pt;
  /** How far the curve bows from a straight line, in px; positive dips below, negative arcs above. */
  arc?: number;
  /** Seconds. */
  duration?: number;
  delay?: number;
  /** Land on a branch at the end (default). Without it Kiri leaves the frame and the component renders nothing. */
  perch?: boolean;
  /** Mood once perched; may change after landing (e.g. "thinking" while a form submits). */
  restMood?: KiriMood;
  /** A short amber sparkle trail behind the bird. */
  trail?: boolean;
  onDone?: () => void;
  className?: string;
}

/**
 * Kiri flies along a smooth curve (quadratic Bézier, banking with the path) and, by default, perches.
 * Plays once on mount. Transform-only (GPU); renders the resting pose immediately under reduced motion
 * or when Kiri is switched off.
 */
export function KiriFlight({
  size = 72, from = { x: -240, y: -120 }, to = { x: 0, y: 0 }, arc = 60, duration = 1.9, delay = 0,
  perch = true, restMood = "happy", trail = false, onDone, className,
}: KiriFlightProps) {
  const kiriOn = useUi((s) => s.kiriEnabled);
  const reduce = useReducedMotion();
  const still = !kiriOn || !!reduce;
  const fx = from.x, fy = from.y, tx = to.x, ty = to.y;
  const cx = (fx + tx) / 2, cy = (fy + ty) / 2 + arc;
  const facing = tx >= fx ? 1 : -1;
  const t = useMotionValue(still ? 1 : 0);
  const x = useTransform(t, (v) => bez(fx, cx, tx, v));
  const y = useTransform(t, (v) => bez(fy, cy, ty, v));
  const rotate = useTransform(t, (v) => {
    const a = (Math.atan2(facing * bezD(fy, cy, ty, v), facing * bezD(fx, cx, tx, v)) * 180) / Math.PI;
    return Math.max(-28, Math.min(28, a)) * 0.75 * (1 - smooth(0.82, 1, v));
  });
  const [phase, setPhase] = React.useState<"fly" | "land" | "rest" | "gone">(still ? "rest" : "fly");
  const onDoneRef = React.useRef(onDone);
  onDoneRef.current = onDone;

  React.useEffect(() => {
    if (still) { t.set(1); setPhase(perch ? "rest" : "gone"); return; }
    t.set(0);
    setPhase("fly");
    const off = t.on("change", (v) => { if (v > 0.84) setPhase((p) => (p === "fly" ? "land" : p)); });
    const run = animate(t, 1, {
      duration, delay, ease: [0.45, 0, 0.2, 1],
      onComplete: () => { setPhase(perch ? "rest" : "gone"); onDoneRef.current?.(); },
    });
    return () => { run.stop(); off(); };
    // Plays once per mount; later prop changes (other than restMood) are intentionally ignored.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [still]);

  if (phase === "gone") return null;
  const mood: KiriMood = phase === "rest" ? restMood : phase === "land" && perch ? "landing" : "flying";
  return (
    <div className={cn("relative shrink-0", className)} style={{ width: size, height: size }}>
      {perch && !still && phase !== "rest" && (
        <motion.svg data-mascot="" aria-hidden="true" viewBox="0 0 120 120" width={size} height={size} className="absolute inset-0 overflow-visible"
          initial={{ opacity: 0, scaleX: 0.5 }} animate={{ opacity: 1, scaleX: 1 }} transition={{ duration: 0.5, delay: delay + duration * 0.45, ease: [0.22, 1, 0.36, 1] }}>
          <rect x="20" y="100" width="80" height="5" rx="2.5" fill="var(--kiri-perch)" />
        </motion.svg>
      )}
      {trail && !still && TRAIL.map((k) => (
        <motion.svg key={k} data-mascot="" aria-hidden="true" viewBox="-6 -6 12 12" width={10 + (k * 10) % 5} height={10 + (k * 10) % 5}
          className="pointer-events-none absolute overflow-visible"
          style={{ left: bez(fx, cx, tx, k) + size * (0.5 - 0.18 * facing), top: bez(fy, cy, ty, k) + size * 0.55 }}
          initial={{ opacity: 0, scale: 0.3, y: 0 }} animate={{ opacity: [0, 1, 0], scale: [0.3, 1, 0.5], y: [0, 6, 14] }}
          transition={{ duration: 0.9, delay: delay + duration * k + 0.05, ease: "easeOut" }}>
          <path fill="var(--highlight)" d="M0 -5L1.5 -1.5L5 0L1.5 1.5L0 5L-1.5 1.5L-5 0L-1.5 -1.5Z" />
        </motion.svg>
      ))}
      <motion.div className="absolute inset-0 will-change-transform" style={{ x, y, rotate }}>
        <motion.div style={{ scaleX: facing, originY: 1 }}
          animate={phase === "rest" && !still ? { scaleY: [0.9, 1.04, 1] } : undefined} transition={{ duration: 0.38, ease: "easeOut" }}>
          <Kiri size={size} mood={mood} />
        </motion.div>
      </motion.div>
    </div>
  );
}

/** Loading indicator: Kiri flying over a flowing water line (just the water line when Kiri is off). */
export function KiriLoader({ size = 64, label = "Loading" }: { size?: number; label?: string }) {
  const kiri = useUi((s) => s.kiriEnabled);
  return (
    <div role="status" className="flex flex-col items-center gap-2">
      {kiri && <span className="kiri-part kiri-hover"><Kiri size={size} mood="flying" /></span>}
      <svg width="88" height="10" viewBox="0 0 88 10" aria-hidden="true" className="overflow-hidden">
        <g className="aay-loop aay-flow">
          <path d="M0 5 Q11 0 22 5 T44 5 T66 5 T88 5 T110 5 T132 5 T154 5 T176 5" stroke="var(--accent)" strokeOpacity=".55" strokeWidth="2" fill="none" strokeLinecap="round" />
        </g>
      </svg>
      <span className="sr-only">{label}</span>
    </div>
  );
}

// Empty states: at most one fly-in every couple of minutes (on mount only), otherwise a calm idle pose.
let lastEmptyFlight = -Infinity;

/** Empty state with Kiri (when enabled in preferences), falling back to the module icon. */
export function KiriEmpty({ title, description, action, icon }: { title: string; description?: string; action?: React.ReactNode; icon?: string }) {
  const kiri = useUi((s) => s.kiriEnabled);
  const [fly, setFly] = React.useState(false);
  React.useLayoutEffect(() => {
    const now = Date.now();
    if (now - lastEmptyFlight > 120_000) { lastEmptyFlight = now; setFly(true); }
  }, []);
  const mascot = fly
    ? <KiriFlight size={72} from={{ x: -150, y: -70 }} arc={40} duration={1.6} restMood="waiting" />
    : <Kiri size={72} mood="waiting" />;
  return <EmptyState icon={kiri ? <span className="kiri-hover-lift inline-flex">{mascot}</span> : icon ? <Icon name={icon} /> : undefined} title={title} description={description} action={action} />;
}

// ------------------------------------------------------------------ celebration
/**
 * Celebrate a milestone (task completed, inbox zero…): Kiri swoops across the screen with a small amber
 * sparkle trail. Fire-and-forget, callable from anywhere. Throttled to once per ~20 s and skipped when
 * Kiri is off, the user prefers reduced motion, or the tab is hidden. Returns whether it will play.
 */
export function celebrate(): boolean {
  if (typeof window === "undefined" || document.hidden) return false;
  if (!useUi.getState().kiriEnabled) return false;
  if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return false;
  return useCelebration.getState().fire();
}

/** Mounted once by the app providers; renders the swoop triggered by `celebrate()`. */
export function KiriCelebration() {
  const seq = useCelebration((s) => s.seq);
  const [flight, setFlight] = React.useState<{ key: number; from: Pt; to: Pt; arc: number } | null>(null);
  React.useEffect(() => {
    if (!seq) return;
    const w = window.innerWidth, h = window.innerHeight;
    setFlight({ key: seq, from: { x: -90, y: h * 0.7 }, to: { x: w + 40, y: h * 0.12 }, arc: -h * 0.22 });
  }, [seq]);
  if (!flight) return null;
  return (
    <div aria-hidden="true" className="pointer-events-none fixed inset-0 z-[80] overflow-hidden">
      <KiriFlight key={flight.key} size={56} from={flight.from} to={flight.to} arc={flight.arc} duration={2.2}
        perch={false} trail className="absolute left-0 top-0" onDone={() => setFlight(null)} />
    </div>
  );
}
