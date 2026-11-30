"use client";
/** Quick-create popover (anchored to a selected time block) and the event details popover. */
import * as React from "react";
import * as PopoverPrimitive from "@radix-ui/react-popover";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { addDays, format } from "date-fns";
import { Clock, ExternalLink, FolderKanban, MapPin, Pencil, Trash2, Users, X } from "lucide-react";
import { Avatar, Badge, Button, Input, NativeSelect, Popover, PopoverContent, cn , DateInput } from "@aayama/ui";
import { ApiError, api, newIdempotencyKey, toast, type Project, type WorkspaceInfo } from "@aayama/sdk";
import { RESPONSE_LABEL, calKeys, calendarApi, type CalendarEvent, type EventDetail, type EventKind } from "./api";
import { whenLabel } from "./dates";
import type { EventDraft } from "./event-dialog";
import { eventColor } from "./hooks";
import type { AnchorRect, SlotSelection } from "./time-grid";

/** A popover positioned against an arbitrary on-screen rect (a grid block, an event, a month cell). */
function AnchoredPopover({ anchor, onClose, restoreFocus, label, className, children, initialFocus }: {
  anchor: AnchorRect; onClose: () => void; restoreFocus?: HTMLElement | null; label: string; className?: string;
  children: React.ReactNode; initialFocus?: React.RefObject<HTMLElement | null>;
}) {
  const virtualRef = React.useRef({ getBoundingClientRect: anchor });
  virtualRef.current.getBoundingClientRect = anchor;
  return (
    <Popover open onOpenChange={(o) => { if (!o) onClose(); }}>
      <PopoverPrimitive.Anchor virtualRef={virtualRef} />
      <PopoverContent side="right" align="start" sideOffset={8} collisionPadding={12} aria-label={label}
        className={cn("w-[min(22rem,calc(100vw-1.5rem))] p-0", className)}
        onOpenAutoFocus={(e) => { if (initialFocus?.current) { e.preventDefault(); initialFocus.current.focus(); } }}
        onCloseAutoFocus={(e) => { e.preventDefault(); if (restoreFocus?.isConnected) restoreFocus.focus({ preventScroll: true }); }}>
        {children}
      </PopoverContent>
    </Popover>
  );
}

const dateValue = (d: Date) => format(d, "yyyy-MM-dd");
const timeValue = (d: Date) => format(d, "HH:mm");
const at = (date: string, time: string) => new Date(`${date}T${time || "00:00"}:00`);

export function QuickCreate({ ws, selection, anchor, restoreFocus, onChange, onClose, onMore }: {
  ws: WorkspaceInfo; selection: SlotSelection; anchor: AnchorRect; restoreFocus?: HTMLElement | null;
  /** Editing the time fields moves the highlighted block. */
  onChange: (s: SlotSelection) => void; onClose: () => void; onMore: (draft: EventDraft) => void;
}) {
  const qc = useQueryClient();
  const titleRef = React.useRef<HTMLInputElement>(null);
  const [title, setTitle] = React.useState("");
  const [kind, setKind] = React.useState<EventKind>("event");
  const [projectId, setProjectId] = React.useState("");
  const [error, setError] = React.useState<string | null>(null);
  const [idem] = React.useState(newIdempotencyKey);
  const projectsEnabled = ws.modules.includes("projects");
  const projects = useQuery({
    queryKey: ["workspace", ws.id, "projects", { status: "" }],
    queryFn: () => api.get<Project[]>(`/workspaces/${ws.id}/projects`),
    enabled: projectsEnabled,
    staleTime: 60_000,
  });
  const { start, end, allDay } = selection;
  const lastDay = allDay ? addDays(end, -1) : end;

  const setTimes = (patch: { date?: string; from?: string; to?: string; allDay?: boolean }) => {
    const date = patch.date ?? dateValue(start);
    const nextAllDay = patch.allDay ?? allDay;
    if (nextAllDay) {
      const s = at(date, "00:00");
      onChange({ start: s, end: addDays(s, Math.max(1, Math.round((end.getTime() - start.getTime()) / 86_400_000)) || 1), allDay: true });
      return;
    }
    const wasAllDay = allDay && patch.allDay === false;
    const from = patch.from ?? (wasAllDay ? "09:00" : timeValue(start));
    const to = patch.to ?? (wasAllDay ? "10:00" : timeValue(end));
    const s = at(date, from);
    let e: Date;
    if (patch.from !== undefined) {
      e = new Date(s.getTime() + Math.max(15 * 60_000, end.getTime() - start.getTime())); // moving the start keeps the length
    } else {
      e = at(date, to);
      if (e <= s) e = addDays(e, 1); // an end before the start means the next day
    }
    onChange({ start: s, end: e, allDay: false });
  };

  const draft = (): EventDraft => ({ title: title.trim(), kind, start, end, allDay, projectId: projectId || null });
  const save = useMutation({
    mutationFn: () => calendarApi.create(ws.id, {
      title: title.trim(), kind, all_day: allDay, starts_at: start.toISOString(), ends_at: end.toISOString(), project_id: projectId || null,
    }, idem),
    onSuccess: (ev) => {
      qc.invalidateQueries({ queryKey: calKeys.all(ws.id) });
      toast.success(`Added “${ev.title}”`);
      onClose();
    },
    onError: (e) => setError(e instanceof ApiError ? e.message : "Couldn't create the event"),
  });

  return (
    <AnchoredPopover anchor={anchor} onClose={onClose} restoreFocus={restoreFocus} label="Quick create event" initialFocus={titleRef}>
      <form className="grid gap-3 p-3" onSubmit={(e) => { e.preventDefault(); if (title.trim() && !save.isPending) save.mutate(); }}>
        <div className="flex items-start gap-2">
          <label htmlFor="qc-title" className="sr-only">Title</label>
          <Input id="qc-title" ref={titleRef} value={title} maxLength={200} placeholder="Add title" autoComplete="off"
            className="h-9 flex-1 text-base font-medium" onChange={(e) => setTitle(e.target.value)} />
          <Button type="button" variant="ghost" size="icon-sm" aria-label="Close" onClick={onClose}><X /></Button>
        </div>
        <div role="radiogroup" aria-label="Type" className="inline-flex w-fit rounded-[var(--radius-md)] border border-[var(--border)] p-0.5">
          {(["event", "meeting"] as const).map((k) => (
            <button key={k} type="button" role="radio" aria-checked={kind === k} onClick={() => setKind(k)}
              className={cn("rounded px-3 py-1 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]",
                kind === k ? "bg-[var(--accent-soft)] font-medium text-[var(--accent-strong)]" : "text-[var(--muted)] hover:text-[var(--fg)]")}>
              {k === "event" ? "Event" : "Meeting"}
            </button>
          ))}
        </div>
        <fieldset className="grid gap-2">
          <legend className="sr-only">When</legend>
          <div className="flex flex-wrap items-center gap-1.5 text-sm">
            <Clock className="size-4 text-[var(--muted)]" aria-hidden />
            <label htmlFor="qc-date" className="sr-only">Date</label>
            <DateInput id="qc-date"  className="h-8 w-auto" value={dateValue(start)} required
              onChange={(e) => e.target.value && setTimes({ date: e.target.value })} />
            {!allDay && (
              <>
                <label htmlFor="qc-from" className="sr-only">Starts at</label>
                <Input id="qc-from" type="time" step={900} className="h-8 w-auto" value={timeValue(start)} required
                  onChange={(e) => e.target.value && setTimes({ from: e.target.value })} />
                <span aria-hidden>–</span>
                <label htmlFor="qc-to" className="sr-only">Ends at</label>
                <Input id="qc-to" type="time" step={900} className="h-8 w-auto" value={timeValue(end)} required
                  onChange={(e) => e.target.value && setTimes({ to: e.target.value })} />
              </>
            )}
          </div>
          <label className="flex w-fit items-center gap-2 text-sm">
            <input type="checkbox" className="size-4 accent-[var(--accent)]" checked={allDay} onChange={(e) => setTimes({ allDay: e.target.checked })} />
            All day{allDay && lastDay > start ? ` · until ${format(lastDay, "EEE d MMM")}` : ""}
          </label>
        </fieldset>
        {projectsEnabled && (
          <div className="flex items-center gap-1.5">
            <FolderKanban className="size-4 text-[var(--muted)]" aria-hidden />
            <label htmlFor="qc-project" className="sr-only">Project</label>
            <NativeSelect id="qc-project" className="h-8" value={projectId} onChange={(e) => setProjectId(e.target.value)}>
              <option value="">No project (whole workspace)</option>
              {(projects.data ?? []).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </NativeSelect>
          </div>
        )}
        {error && <p role="alert" className="text-sm text-[var(--danger)]">{error}</p>}
        <div className="flex items-center justify-between gap-2">
          <Button type="button" variant="ghost" size="sm" onClick={() => onMore(draft())}>More options</Button>
          <Button type="submit" size="sm" loading={save.isPending} disabled={!title.trim()}>Save</Button>
        </div>
      </form>
    </AnchoredPopover>
  );
}

const RESPONSE_TONE = { pending: "neutral", accepted: "success", declined: "danger", tentative: "warning" } as const;

export function EventPeek({ ws, ev, anchor, restoreFocus, projects, canUpdate, canDelete, onClose, onOpenFull, onEdit }: {
  ws: WorkspaceInfo; ev: CalendarEvent; anchor: AnchorRect; restoreFocus?: HTMLElement | null; projects: Map<string, Project>;
  canUpdate: boolean; canDelete: boolean; onClose: () => void; onOpenFull: () => void;
  onEdit: (detail: EventDetail, etag: string | null) => void;
}) {
  const qc = useQueryClient();
  const detail = useQuery({ queryKey: calKeys.detail(ws.id, ev.id), queryFn: () => calendarApi.get(ws.id, ev.id) });
  const d = detail.data?.data;
  const project = ev.project_id ? projects.get(ev.project_id) : undefined;
  const del = useMutation({
    mutationFn: () => calendarApi.remove(ws.id, ev.id),
    onSuccess: () => { qc.invalidateQueries({ queryKey: calKeys.all(ws.id) }); toast.success("Event deleted"); onClose(); },
    onError: (e) => toast.error(e instanceof ApiError ? e.message : "Couldn't delete the event"),
  });
  const closeRef = React.useRef<HTMLButtonElement>(null);
  return (
    <AnchoredPopover anchor={anchor} onClose={onClose} restoreFocus={restoreFocus} label={`${ev.title} details`} initialFocus={closeRef}>
      <div className="grid gap-3 p-3">
        <div className="flex items-center justify-end gap-0.5">
          {canUpdate && (
            <Button variant="ghost" size="icon-sm" aria-label="Edit" disabled={!d} onClick={() => d && onEdit(d, detail.data!.etag)}><Pencil /></Button>
          )}
          {canDelete && (
            <Button variant="ghost" size="icon-sm" aria-label="Delete" className="text-[var(--danger)]" loading={del.isPending}
              onClick={() => confirm(`Delete “${ev.title}”? This cannot be undone.`) && del.mutate()}><Trash2 /></Button>
          )}
          <Button variant="ghost" size="icon-sm" aria-label="Open full details" onClick={onOpenFull}><ExternalLink /></Button>
          <Button ref={closeRef} variant="ghost" size="icon-sm" aria-label="Close" onClick={onClose}><X /></Button>
        </div>
        <div className="flex items-start gap-2.5">
          <span className="mt-1.5 size-3 shrink-0 rounded-sm" style={{ background: eventColor(ev, projects) }} aria-hidden />
          <div className="grid min-w-0 gap-0.5">
            <h2 className="break-words text-base font-semibold leading-snug">{ev.title || "(No title)"}</h2>
            <p className="text-sm text-[var(--muted)]">{whenLabel(ev)}</p>
          </div>
        </div>
        <div className="grid gap-1.5 text-sm">
          <div className="flex flex-wrap items-center gap-2">
            <Badge tone={ev.kind === "meeting" ? "accent" : "neutral"}>{ev.kind === "meeting" ? "Meeting" : "Event"}</Badge>
            {project && <span className="inline-flex min-w-0 items-center gap-1 text-[var(--muted)]"><FolderKanban className="size-3.5 shrink-0" aria-hidden /><span className="truncate">{project.name}</span></span>}
          </div>
          {ev.location && <p className="flex min-w-0 items-center gap-1 text-[var(--muted)]"><MapPin className="size-3.5 shrink-0" aria-hidden /><span className="truncate">{ev.location}</span></p>}
          {ev.description && <p className="line-clamp-3 whitespace-pre-wrap">{ev.description}</p>}
        </div>
        {ev.kind === "meeting" && (
          <div className="grid gap-2 border-t border-[var(--border)] pt-2 text-sm">
            <h3 className="flex items-center gap-1.5 font-medium"><Users className="size-4" aria-hidden /> Attendees ({d?.attendees.length ?? ev.attendee_count})</h3>
            {detail.isLoading ? <p className="text-[var(--muted)]">Loading…</p> : d && d.attendees.length > 0 ? (
              <ul className="grid gap-1">
                {d.attendees.slice(0, 6).map((a) => {
                  const name = a.display_name ?? a.email ?? "Guest";
                  return (
                    <li key={a.id} className="flex items-center gap-2">
                      <Avatar name={name} src={a.avatar_url} size={20} />
                      <span className="min-w-0 flex-1 truncate">{name}</span>
                      <Badge tone={RESPONSE_TONE[a.response]}>{RESPONSE_LABEL[a.response]}</Badge>
                    </li>
                  );
                })}
                {d.attendees.length > 6 && <li className="text-xs text-[var(--muted)]">+{d.attendees.length - 6} more</li>}
              </ul>
            ) : <p className="text-[var(--muted)]">No one invited yet.</p>}
            <h3 className="font-medium">Agenda</h3>
            {d?.agenda ? <p className="line-clamp-5 whitespace-pre-wrap">{d.agenda}</p> : <p className="text-[var(--muted)]">{detail.isLoading ? "Loading…" : "No agenda."}</p>}
          </div>
        )}
        <Button variant="secondary" size="sm" className="justify-self-start" onClick={onOpenFull}>Open details</Button>
      </div>
    </AnchoredPopover>
  );
}
