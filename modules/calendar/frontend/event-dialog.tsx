"use client";
import * as React from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { addDays, format } from "date-fns";
import { Button, Dialog, DialogContent, DialogFooter, Field, Input, NativeSelect, Switch, Textarea } from "@aayama/ui";
import { ApiError, api, newIdempotencyKey, toast, type Project, type WorkspaceInfo } from "@aayama/sdk";
import { calKeys, calendarApi, type EventDetail, type EventInput, type EventKind } from "./api";
import { allDayRange, browserTimeZone, localInputs, toIso } from "./dates";

export interface EventDraft {
  title?: string;
  kind?: EventKind;
  start?: Date;
  /** Exclusive end; for all-day drafts the day after the last day. Defaults to start + 1h / 1 day. */
  end?: Date;
  allDay?: boolean;
  location?: string;
  description?: string;
  projectId?: string | null;
}

interface FormState {
  title: string; kind: EventKind; allDay: boolean; date: string; start: string; endDate: string; end: string;
  location: string; description: string; agenda: string; projectId: string;
}

function initial(existing?: EventDetail | null, draft?: EventDraft): FormState {
  if (existing) {
    const s = localInputs(existing.starts_at);
    const e = localInputs(existing.ends_at);
    const lastDay = existing.all_day ? format(addDays(new Date(existing.ends_at), -1), "yyyy-MM-dd") : e.date;
    return {
      title: existing.title, kind: existing.kind, allDay: existing.all_day, date: s.date, start: s.time,
      endDate: lastDay < s.date ? s.date : lastDay, end: e.time, location: existing.location,
      description: existing.description, agenda: existing.agenda, projectId: existing.project_id ?? "",
    };
  }
  const start = draft?.start ?? new Date(Math.ceil(Date.now() / 1_800_000) * 1_800_000);
  const end = draft?.end && draft.end > start ? draft.end : new Date(start.getTime() + 3_600_000);
  // all-day drafts carry an exclusive end; the form shows the last day
  const endShown = draft?.allDay && draft.end && draft.end > start ? addDays(draft.end, -1) : end;
  return {
    title: draft?.title ?? "", kind: draft?.kind ?? "event", allDay: draft?.allDay ?? false,
    date: format(start, "yyyy-MM-dd"), start: format(start, "HH:mm"), endDate: format(endShown, "yyyy-MM-dd"), end: format(end, "HH:mm"),
    location: draft?.location ?? "", description: draft?.description ?? "", agenda: "", projectId: draft?.projectId ?? "",
  };
}

/** Create or edit an event. Times are entered in the browser's timezone and sent as UTC. */
export function EventDialog({ ws, open, onOpenChange, existing, etag, draft, onSaved, lockProject }: {
  ws: WorkspaceInfo; open: boolean; onOpenChange: (o: boolean) => void; existing?: EventDetail | null; etag?: string | null;
  draft?: EventDraft; onSaved?: (e: EventDetail) => void; lockProject?: boolean;
}) {
  const qc = useQueryClient();
  // Callers mount this only while open, so state starts fresh for every new/edit session.
  const [f, setF] = React.useState<FormState>(() => initial(existing, draft));
  const [idem] = React.useState(newIdempotencyKey);
  const [error, setError] = React.useState<string | null>(null);
  const projectsEnabled = ws.modules.includes("projects");
  const projects = useQuery({
    queryKey: ["workspace", ws.id, "projects", { status: "" }],
    queryFn: () => api.get<Project[]>(`/workspaces/${ws.id}/projects`),
    enabled: open && projectsEnabled && !lockProject,
  });

  const save = useMutation({
    mutationFn: async () => {
      const times = f.allDay ? allDayRange(f.date, f.endDate) : { starts_at: toIso(f.date, f.start), ends_at: toIso(f.endDate || f.date, f.end || f.start) };
      const body: EventInput = {
        title: f.title.trim(), kind: f.kind, all_day: f.allDay, ...times, location: f.location, description: f.description,
        agenda: f.kind === "meeting" ? f.agenda : existing?.agenda ?? "", project_id: f.projectId || null,
      };
      if (new Date(body.ends_at!) < new Date(body.starts_at)) throw new Error("The end must be after the start.");
      if (existing) return (await calendarApi.update(ws.id, existing.id, body, etag)).data;
      return calendarApi.create(ws.id, body, idem);
    },
    onSuccess: (ev) => {
      qc.invalidateQueries({ queryKey: calKeys.all(ws.id) });
      toast.success(existing ? "Event updated" : `Added “${ev.title}”`);
      onOpenChange(false);
      onSaved?.(ev);
    },
    onError: (e) => setError(e instanceof ApiError && e.status === 412
      ? "Someone else changed this event while you were editing. Close and reopen it to see their changes."
      : e instanceof Error ? e.message : "Couldn't save the event"),
  });

  const set = <K extends keyof FormState>(k: K, v: FormState[K]) => setF((s) => ({ ...s, [k]: v }));
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent wide title={existing ? "Edit event" : "New event"} description={`Times are in your timezone (${browserTimeZone()}).`}>
        <form className="grid gap-4" onSubmit={(e) => { e.preventDefault(); if (f.title.trim()) save.mutate(); }}>
          <Field id="ev-title" label="Title"><Input autoFocus required maxLength={200} value={f.title} onChange={(e) => set("title", e.target.value)} placeholder="Sprint review" /></Field>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Field id="ev-kind" label="Type">
              <NativeSelect value={f.kind} onChange={(e) => set("kind", e.target.value as EventKind)}>
                <option value="event">Event</option><option value="meeting">Meeting (agenda + action items)</option>
              </NativeSelect>
            </Field>
            <div className="flex items-end gap-2 pb-2">
              <Switch id="ev-allday" checked={f.allDay} onCheckedChange={(v) => set("allDay", v)} />
              <label htmlFor="ev-allday" className="text-sm">All day</label>
            </div>
          </div>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            <Field id="ev-date" label="Starts"><Input type="date" required value={f.date} onChange={(e) => { set("date", e.target.value); if (e.target.value > f.endDate) set("endDate", e.target.value); }} /></Field>
            {!f.allDay && <Field id="ev-start" label="At"><Input type="time" required value={f.start} onChange={(e) => set("start", e.target.value)} /></Field>}
            <Field id="ev-end-date" label="Ends"><Input type="date" required min={f.date} value={f.endDate} onChange={(e) => set("endDate", e.target.value)} /></Field>
            {!f.allDay && <Field id="ev-end" label="At"><Input type="time" required value={f.end} onChange={(e) => set("end", e.target.value)} /></Field>}
          </div>
          <Field id="ev-location" label="Location"><Input maxLength={300} value={f.location} onChange={(e) => set("location", e.target.value)} placeholder="Room 4 or a meeting link" /></Field>
          {projectsEnabled && !lockProject && (
            <Field id="ev-project" label="Project" hint="Project events are visible to that project's members only.">
              <NativeSelect value={f.projectId} onChange={(e) => set("projectId", e.target.value)}>
                <option value="">No project (whole workspace)</option>
                {(projects.data ?? []).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
              </NativeSelect>
            </Field>
          )}
          <Field id="ev-desc" label="Description"><Textarea rows={2} value={f.description} onChange={(e) => set("description", e.target.value)} /></Field>
          {f.kind === "meeting" && (
            <Field id="ev-agenda" label="Agenda" hint="One topic per line."><Textarea rows={4} value={f.agenda} onChange={(e) => set("agenda", e.target.value)} /></Field>
          )}
          {error && <p role="alert" className="text-sm text-[var(--danger)]">{error}</p>}
          <DialogFooter>
            <Button type="button" variant="secondary" onClick={() => onOpenChange(false)}>Cancel</Button>
            <Button type="submit" loading={save.isPending} disabled={!f.title.trim()}>{existing ? "Save changes" : "Create event"}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
