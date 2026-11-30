"use client";
/* Shared UI contracts (§9.4). Any module may use these without importing another module. */
import * as React from "react";
import Link from "next/link";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { formatDistanceToNow } from "date-fns";
import {
  Activity, AlarmClock, Archive, BadgeIndianRupee, Banknote, BookOpen, Box, Briefcase, Calendar, CalendarDays,
  Check, CheckSquare, Circle, ClipboardList, Clock, CreditCard, Droplets, FileText, Folder, FolderKanban, Home,
  Inbox, LayoutDashboard, Link2, ListChecks, Mail, MessageSquare, Milestone, NotebookPen, PenTool, Plus,
  Receipt, Search, Settings, Sparkles, Target, Timer, Trash2, Users, Wallet, Workflow, X, Zap,
} from "lucide-react";
import { Avatar, Badge, Button, EmptyState, Popover, PopoverContent, PopoverTrigger, Skeleton, Textarea, cn } from "@aayama/ui";
import { ApiError, api } from "./api";
import type { EntitySummary, PersonRef, WorkspaceInfo } from "./types";
import { useWsHref } from "./hooks";
import { useUi } from "./ui-store";

// ------------------------------------------------------------------ icons
export const ICONS: Record<string, React.ComponentType<{ className?: string; "aria-hidden"?: boolean }>> = {
  activity: Activity, alarm: AlarmClock, archive: Archive, rupee: BadgeIndianRupee, banknote: Banknote,
  book: BookOpen, box: Box, briefcase: Briefcase, calendar: Calendar, "calendar-days": CalendarDays, check: Check,
  "check-square": CheckSquare, circle: Circle, clipboard: ClipboardList, clock: Clock, "credit-card": CreditCard,
  droplets: Droplets, "file-text": FileText, folder: Folder, "folder-kanban": FolderKanban, home: Home, inbox: Inbox,
  dashboard: LayoutDashboard, link: Link2, "list-checks": ListChecks, mail: Mail, message: MessageSquare,
  milestone: Milestone, notebook: NotebookPen, "pen-tool": PenTool, plus: Plus, receipt: Receipt, search: Search,
  settings: Settings, sparkles: Sparkles, target: Target, timer: Timer, trash: Trash2, users: Users, wallet: Wallet,
  workflow: Workflow, zap: Zap,
};

export function Icon({ name, className }: { name?: string; className?: string }) {
  const C = (name && ICONS[name]) || Circle;
  return <C className={cn("size-4", className)} aria-hidden />;
}

// ------------------------------------------------------------------ page chrome
export function PageHeader({ title, description, actions, icon }: { title: string; description?: string; actions?: React.ReactNode; icon?: string }) {
  return (
    <header className="mb-6 flex flex-wrap items-start justify-between gap-x-4 gap-y-3">
      <div className="flex min-w-0 items-start gap-3">
        {icon && <span className="mt-0.5 inline-flex size-8 shrink-0 items-center justify-center rounded-[var(--radius-md)] border border-[color-mix(in_srgb,var(--accent)_18%,transparent)] bg-[var(--accent-soft)] text-[var(--accent)]"><Icon name={icon} /></span>}
        <div className="min-w-0">
          <h1 className="text-xl font-semibold leading-tight tracking-[-0.018em] text-[var(--fg)] outline-none" tabIndex={-1}>{title}</h1>
          {description && <p className="mt-1 text-sm text-[var(--muted)]">{description}</p>}
        </div>
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </header>
  );
}

export function ErrorState({ error, retry }: { error: unknown; retry?: () => void }) {
  const msg = error instanceof ApiError ? error.message : "Something went wrong. Please try again.";
  const forbidden = error instanceof ApiError && (error.status === 403 || error.status === 404);
  return (
    <EmptyState
      title={forbidden ? "Not available" : "Couldn't load this"}
      description={forbidden ? "You don't have access to this, or it no longer exists." : msg}
      action={retry && !forbidden ? <Button variant="secondary" size="sm" onClick={retry}>Try again</Button> : undefined}
    />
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
    <span className="inline-flex items-center gap-1.5">
      <Avatar name={person.display_name || person.email || "?"} src={person.avatar_url} size={size} />
      {showName && <span className="text-sm">{person.display_name}</span>}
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

/** Role chip: colour AND text, never colour alone (§18). */
export function RoleChip({ role }: { role: string }) {
  const c = ROLE_STYLE[role] ?? "var(--muted)";
  return (
    <span className="inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-xs font-medium capitalize"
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
    <span className="inline-flex max-w-full items-center gap-1.5 rounded-[var(--radius-sm)] border border-[var(--border)] bg-[var(--surface)] px-2 py-1 text-sm shadow-[var(--shadow-xs)]">
      <Icon name={entity.icon} className="text-[var(--muted)]" />
      <Link className="truncate hover:underline" href={href(entity.path)}>{entity.title}</Link>
      <span className="text-xs capitalize text-[var(--muted)]">{entity.type.replace("_", " ")}</span>
      {onRemove && (
        <button onClick={onRemove} className="rounded p-0.5 text-[var(--muted)] hover:bg-[var(--surface-2)]" aria-label={`Remove link to ${entity.title}`}>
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
                <Icon name={r.icon} className="text-[var(--muted)]" />
                <span className="flex-1 truncate">{r.title}</span>
                <Badge className="capitalize">{r.type.replace("_", " ")}</Badge>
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
      <div className="flex items-center justify-between gap-2">
        <h3 id={`links-${entity.id}`} className="text-sm font-semibold">Linked items</h3>
        {canEdit && (
          <div className="flex items-center gap-1">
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
              <li key={l.id} className="flex items-center gap-1">
                <span className="text-xs text-[var(--muted)]">{l.direction === "incoming" && l.relation === "blocks" ? "Blocked by" : RELATION_LABEL[l.relation]}</span>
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
        <li key={e.id} className="flex gap-2 text-sm">
          <Avatar name={e.actor_name ?? "System"} src={e.actor_avatar} size={22} />
          <div className="min-w-0">
            <p className="leading-snug">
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
            <p className="text-xs text-[var(--muted)]"><span className="font-medium text-[var(--fg)]">{c.author.display_name}</span> · {formatDistanceToNow(new Date(c.created_at), { addSuffix: true })}</p>
            <p className="whitespace-pre-wrap text-sm">{c.body}</p>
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

// ------------------------------------------------------------------ Kiri, the optional mascot (§18)
// Kiri is a kingfisher: flat, geometric, coloured only through the --kiri-* tokens (globals.css) so it
// follows light/dark themes. Motion (bob, blink, head tilt, wing flap) lives in globals.css and runs
// only under `prefers-reduced-motion: no-preference`.
// Export names `Kiri` / `KiriEmpty` are kept for compatibility until the codebase-wide rename to Kiri.

export type KiriMood = "happy" | "waiting" | "high-five";

function Sparkle({ x, y, r = 4, delay = 0 }: { x: number; y: number; r?: number; delay?: number }) {
  const k = r * 0.3;
  return (
    <path className="kiri-part kiri-twinkle" style={{ animationDelay: `${delay}ms` }} fill="var(--highlight)"
      d={`M${x} ${y - r}L${x + k} ${y - k}L${x + r} ${y}L${x + k} ${y + k}L${x} ${y + r}L${x - k} ${y + k}L${x - r} ${y}L${x - k} ${y - k}Z`} />
  );
}

/** Kiri the kingfisher. Decorative companion; never the only carrier of information. */
export function Kiri({ size = 72, mood = "happy", className }: { size?: number; mood?: KiriMood; className?: string }) {
  const celebrating = mood === "high-five";
  return (
    <svg width={size} height={size} viewBox="0 0 120 120" role="img" aria-label="Kiri the kingfisher" data-mascot=""
      className={cn("shrink-0 overflow-visible", className)}>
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
        {/* head: static offset for "waiting" (looking up), animated tilt inside */}
        <g transform={mood === "waiting" ? "rotate(-8 62 50)" : undefined}>
          <g className={cn("kiri-part", mood === "waiting" && "kiri-tilt")}>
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
      {celebrating && (
        <g aria-hidden="true">
          <Sparkle x={92} y={20} r={5} />
          <Sparkle x={106} y={31} r={3.5} delay={400} />
          <Sparkle x={80} y={10} r={3} delay={800} />
        </g>
      )}
    </svg>
  );
}

/** Empty state with Kiri (when enabled in preferences), falling back to the module icon. */
export function KiriEmpty({ title, description, action, icon }: { title: string; description?: string; action?: React.ReactNode; icon?: string }) {
  const kiri = useUi((s) => s.kiriEnabled);
  return <EmptyState icon={kiri ? <Kiri size={72} mood="waiting" /> : icon ? <Icon name={icon} /> : undefined} title={title} description={description} action={action} />;
}
