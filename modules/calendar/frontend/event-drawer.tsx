"use client";
import * as React from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { format } from "date-fns";
import { ClipboardList, MapPin, Pencil, Plus, Trash2, UserMinus, Users } from "lucide-react";
import { Avatar, Badge, Button, Dialog, DialogContent, Input, NativeSelect, Textarea , DateInput } from "@aayama/ui";
import {
  ActivityFeed, ApiError, ErrorState, LinkedItemsPanel, LoadingRows, toast, useMe, usePermission, type WorkspaceInfo,
} from "@aayama/sdk";
import { RESPONSE_LABEL, calKeys, calendarApi, type AttendeeResponse, type EventDetail } from "./api";
import { whenLabel } from "./dates";
import { EventDialog } from "./event-dialog";

const RESPONSE_TONE = { pending: "neutral", accepted: "success", declined: "danger", tentative: "warning" } as const;

function useEvent(ws: WorkspaceInfo, id: string) {
  return useQuery({ queryKey: calKeys.detail(ws.id, id), queryFn: () => calendarApi.get(ws.id, id) });
}

function Attendees({ ws, ev, canEdit }: { ws: WorkspaceInfo; ev: EventDetail; canEdit: boolean }) {
  const qc = useQueryClient();
  const { data: me } = useMe();
  const [pick, setPick] = React.useState("");
  const [email, setEmail] = React.useState("");
  const members = useQuery({ queryKey: ["workspace", ws.id, "members"], queryFn: () => calendarApi.members(ws.id), enabled: canEdit });
  const refresh = (d?: EventDetail) => {
    if (d) qc.setQueryData(calKeys.detail(ws.id, ev.id), (old: { data: EventDetail } | undefined) => old ? { ...old, data: { ...old.data, attendees: d.attendees } } : old);
    qc.invalidateQueries({ queryKey: calKeys.all(ws.id) });
  };
  const onError = (e: unknown) => toast.error(e instanceof ApiError ? e.message : "Couldn't update attendees");
  const add = useMutation({
    mutationFn: (p: { user_id?: string; email?: string }) => calendarApi.addAttendees(ws.id, ev.id, [p]),
    onSuccess: (d) => { setPick(""); setEmail(""); refresh(d); }, onError,
  });
  const respond = useMutation({
    mutationFn: ({ id, r }: { id: string; r: AttendeeResponse }) => calendarApi.respond(ws.id, ev.id, id, r),
    onSuccess: refresh, onError,
  });
  const remove = useMutation({ mutationFn: (id: string) => calendarApi.removeAttendee(ws.id, ev.id, id), onSuccess: () => refresh(), onError });
  const invited = new Set(ev.attendees.map((a) => a.user_id).filter(Boolean));
  const candidates = (members.data ?? []).filter((m) => !invited.has(m.user_id));
  return (
    <section aria-labelledby="ev-attendees" className="grid gap-2">
      <h3 id="ev-attendees" className="flex items-center gap-1.5 text-sm font-semibold"><Users className="size-4" aria-hidden /> Attendees ({ev.attendees.length})</h3>
      {ev.attendees.length === 0 && <p className="text-sm text-[var(--muted)]">No one invited yet.</p>}
      <ul className="grid gap-1.5">
        {ev.attendees.map((a) => {
          const name = a.display_name ?? a.email ?? "Guest";
          const mine = a.user_id === me?.user.id;
          return (
            <li key={a.id} className="flex flex-wrap items-center gap-2 text-sm">
              <Avatar name={name} src={a.avatar_url} size={24} />
              <span className="min-w-0 flex-1 truncate">{name}{mine && <span className="text-[var(--muted)]"> (you)</span>}</span>
              {mine ? (
                <>
                  <label htmlFor={`resp-${a.id}`} className="sr-only">Your reply</label>
                  <NativeSelect id={`resp-${a.id}`} className="h-8 w-36" value={a.response}
                    onChange={(e) => respond.mutate({ id: a.id, r: e.target.value as AttendeeResponse })}>
                    {Object.entries(RESPONSE_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                  </NativeSelect>
                </>
              ) : <Badge tone={RESPONSE_TONE[a.response]}>{RESPONSE_LABEL[a.response]}</Badge>}
              {(canEdit || mine) && (
                <Button variant="ghost" size="icon-sm" aria-label={mine ? "Leave this event" : `Remove ${name}`} onClick={() => remove.mutate(a.id)}><UserMinus /></Button>
              )}
            </li>
          );
        })}
      </ul>
      {canEdit && (
        <div className="grid gap-2 sm:grid-cols-2">
          <form className="flex gap-1" onSubmit={(e) => { e.preventDefault(); if (pick) add.mutate({ user_id: pick }); }}>
            <label htmlFor="att-member" className="sr-only">Invite a member</label>
            <NativeSelect id="att-member" className="h-8" value={pick} onChange={(e) => setPick(e.target.value)}>
              <option value="">Invite a member…</option>
              {candidates.map((m) => <option key={m.user_id} value={m.user_id}>{m.display_name}</option>)}
            </NativeSelect>
            <Button size="sm" type="submit" variant="secondary" disabled={!pick}>Invite</Button>
          </form>
          <form className="flex gap-1" onSubmit={(e) => { e.preventDefault(); if (email.trim()) add.mutate({ email: email.trim() }); }}>
            <label htmlFor="att-email" className="sr-only">Invite by email</label>
            <Input id="att-email" type="email" className="h-8" placeholder="or an email address" value={email} onChange={(e) => setEmail(e.target.value)} />
            <Button size="sm" type="submit" variant="secondary" disabled={!email.trim()}>Add</Button>
          </form>
        </div>
      )}
    </section>
  );
}

function Agenda({ ws, ev, etag, canEdit }: { ws: WorkspaceInfo; ev: EventDetail; etag: string | null; canEdit: boolean }) {
  const qc = useQueryClient();
  const [text, setText] = React.useState(ev.agenda);
  React.useEffect(() => setText(ev.agenda), [ev.agenda]);
  const save = useMutation({
    mutationFn: () => calendarApi.update(ws.id, ev.id, { agenda: text }, etag),
    onSuccess: (r) => { qc.setQueryData(calKeys.detail(ws.id, ev.id), r); toast.success("Agenda saved"); },
    onError: (e) => toast.error(e instanceof ApiError && e.status === 412 ? "Someone else edited this meeting. Reopen it to see the latest agenda." : "Couldn't save the agenda"),
  });
  return (
    <section aria-labelledby="ev-agenda" className="grid gap-2">
      <h3 id="ev-agenda" className="text-sm font-semibold">Agenda</h3>
      {canEdit ? (
        <>
          <label htmlFor="agenda-text" className="sr-only">Agenda</label>
          <Textarea id="agenda-text" rows={4} value={text} onChange={(e) => setText(e.target.value)} placeholder="Topics to cover, one per line" />
          {text !== ev.agenda && <div className="flex justify-end"><Button size="sm" onClick={() => save.mutate()} loading={save.isPending}>Save agenda</Button></div>}
        </>
      ) : ev.agenda ? <p className="whitespace-pre-wrap text-sm">{ev.agenda}</p> : <p className="text-sm text-[var(--muted)]">No agenda.</p>}
    </section>
  );
}

function ActionItems({ ws, ev, canEdit }: { ws: WorkspaceInfo; ev: EventDetail; canEdit: boolean }) {
  const qc = useQueryClient();
  const [title, setTitle] = React.useState("");
  const [assignee, setAssignee] = React.useState("");
  const [due, setDue] = React.useState("");
  const people = ev.attendees.filter((a) => a.user_id);
  const refresh = () => { qc.invalidateQueries({ queryKey: calKeys.detail(ws.id, ev.id) }); };
  const add = useMutation({
    mutationFn: () => calendarApi.addActionItem(ws.id, ev.id, { title: title.trim(), assignee_id: assignee || null, due_date: due || null }),
    onSuccess: () => {
      setTitle(""); setAssignee(""); setDue(""); refresh();
      toast.success(ws.modules.includes("tasks") ? "Action item added — it will also appear in Tasks" : "Action item added");
    },
    onError: (e) => toast.error(e instanceof ApiError ? e.message : "Couldn't add the action item"),
  });
  const remove = useMutation({ mutationFn: (id: string) => calendarApi.removeActionItem(ws.id, ev.id, id), onSuccess: refresh });
  return (
    <section aria-labelledby="ev-actions" className="grid gap-2">
      <h3 id="ev-actions" className="flex items-center gap-1.5 text-sm font-semibold"><ClipboardList className="size-4" aria-hidden /> Action items</h3>
      {ev.action_items.length === 0 ? <p className="text-sm text-[var(--muted)]">No action items yet.</p> : (
        <ul className="grid gap-1">
          {ev.action_items.map((i) => (
            <li key={i.id} className="flex items-center gap-2 rounded-md bg-[var(--surface-2)] px-2 py-1.5 text-sm">
              <span className="min-w-0 flex-1 truncate">{i.title}</span>
              {i.assignee_name && <span className="text-xs text-[var(--muted)]">{i.assignee_name}</span>}
              {i.due_date && <span className="text-xs text-[var(--muted)]">due {format(new Date(`${i.due_date}T00:00:00`), "d MMM")}</span>}
              {canEdit && <Button variant="ghost" size="icon-sm" aria-label={`Remove ${i.title}`} onClick={() => remove.mutate(i.id)}><Trash2 /></Button>}
            </li>
          ))}
        </ul>
      )}
      {canEdit && (
        <form className="grid gap-2 sm:grid-cols-[1fr_auto_auto_auto]" onSubmit={(e) => { e.preventDefault(); if (title.trim()) add.mutate(); }}>
          <label htmlFor="ai-title" className="sr-only">New action item</label>
          <Input id="ai-title" className="h-8" placeholder="Add an action item…" value={title} onChange={(e) => setTitle(e.target.value)} maxLength={300} />
          <label htmlFor="ai-assignee" className="sr-only">Assignee</label>
          <NativeSelect id="ai-assignee" className="h-8 sm:w-36" value={assignee} onChange={(e) => setAssignee(e.target.value)}>
            <option value="">Unassigned</option>
            {people.map((a) => <option key={a.id} value={a.user_id!}>{a.display_name ?? a.email}</option>)}
          </NativeSelect>
          <label htmlFor="ai-due" className="sr-only">Due date</label>
          <DateInput id="ai-due"  className="h-8 sm:w-36" value={due} onChange={(e) => setDue(e.target.value)} />
          <Button size="sm" type="submit" disabled={!title.trim()} loading={add.isPending}><Plus /> Add</Button>
        </form>
      )}
    </section>
  );
}

/** Deep-linkable event drawer (`?event=<id>`). */
export function EventDrawer({ ws, eventId, onClose }: { ws: WorkspaceInfo; eventId: string; onClose: () => void }) {
  const qc = useQueryClient();
  const { data, isLoading, error, refetch } = useEvent(ws, eventId);
  const ev = data?.data;
  const canUpdate = usePermission("event.update", { projectId: ev?.project_id });
  const canDelete = usePermission("event.delete", { projectId: ev?.project_id });
  const [editing, setEditing] = React.useState(false);
  const del = useMutation({
    mutationFn: () => calendarApi.remove(ws.id, eventId),
    onSuccess: () => { qc.invalidateQueries({ queryKey: calKeys.all(ws.id) }); toast.success("Event deleted"); onClose(); },
    onError: (e) => toast.error(e instanceof ApiError ? e.message : "Couldn't delete the event"),
  });
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent title={ev?.title ?? "Event"} description={ev ? whenLabel(ev) : undefined}
        className="left-auto right-0 top-0 h-full max-h-screen w-full max-w-xl translate-x-0 translate-y-0 content-start rounded-none sm:w-[36rem]">
        {isLoading ? <LoadingRows rows={5} /> : error || !ev ? <ErrorState error={error} retry={refetch} /> : (
          <div className="grid gap-6">
            <div className="flex flex-wrap items-center gap-2 text-sm">
              <Badge tone={ev.kind === "meeting" ? "accent" : "neutral"}>{ev.kind === "meeting" ? "Meeting" : "Event"}</Badge>
              {ev.location && <span className="inline-flex items-center gap-1 text-[var(--muted)]"><MapPin className="size-3.5" aria-hidden />{ev.location}</span>}
              <div className="ml-auto flex gap-1">
                {canUpdate && <Button size="sm" variant="secondary" onClick={() => setEditing(true)}><Pencil /> Edit</Button>}
                {canDelete && (
                  <Button size="sm" variant="ghost" className="text-[var(--danger)]" loading={del.isPending}
                    onClick={() => confirm(`Delete “${ev.title}”? This cannot be undone.`) && del.mutate()}><Trash2 /> Delete</Button>
                )}
              </div>
            </div>
            {ev.description && <p className="whitespace-pre-wrap text-sm">{ev.description}</p>}
            <Attendees ws={ws} ev={ev} canEdit={canUpdate} />
            {ev.kind === "meeting" && <Agenda ws={ws} ev={ev} etag={data!.etag} canEdit={canUpdate} />}
            {ev.kind === "meeting" && <ActionItems ws={ws} ev={ev} canEdit={canUpdate} />}
            <LinkedItemsPanel workspace={ws} entity={{ type: "event", id: ev.id }} canEdit={canUpdate} />
            <section aria-labelledby="ev-activity" className="grid gap-2">
              <h3 id="ev-activity" className="text-sm font-semibold">Activity</h3>
              <ActivityFeed workspace={ws} scope={{ entity_type: "event", entity_id: ev.id }} limit={10} />
            </section>
          </div>
        )}
        {editing && ev && (
          <EventDialog ws={ws} open onOpenChange={setEditing} existing={ev} etag={data!.etag}
            onSaved={() => refetch()} />
        )}
      </DialogContent>
    </Dialog>
  );
}
