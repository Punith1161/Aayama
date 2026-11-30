import { api, newIdempotencyKey } from "@aayama/sdk";

export type EventKind = "event" | "meeting";
export type AttendeeResponse = "pending" | "accepted" | "declined" | "tentative";

export interface CalendarEvent {
  id: string;
  workspace_id: string;
  project_id: string | null;
  title: string;
  description: string;
  agenda: string;
  kind: EventKind;
  starts_at: string;
  ends_at: string;
  all_day: boolean;
  location: string;
  created_by: string;
  created_at: string;
  updated_at: string;
  attendee_count: number;
  my_response: AttendeeResponse | null;
  /** The row version (same as the ETag header); send it as If-Match when moving/resizing from a list. */
  etag?: string | null;
}

export interface Attendee {
  id: string;
  user_id: string | null;
  email: string | null;
  display_name: string | null;
  avatar_url: string | null;
  response: AttendeeResponse;
}

export interface ActionItem {
  id: string;
  event_id: string;
  title: string;
  assignee_id: string | null;
  assignee_name: string | null;
  due_date: string | null;
  created_at: string;
}

export interface EventDetail extends CalendarEvent {
  attendees: Attendee[];
  action_items: ActionItem[];
}

export interface EventInput {
  title: string;
  description?: string;
  agenda?: string;
  kind?: EventKind;
  starts_at: string;
  ends_at?: string | null;
  all_day?: boolean;
  location?: string;
  project_id?: string | null;
  attendees?: { user_id?: string; email?: string }[];
}

export interface WsMember { user_id: string; display_name: string; email?: string; avatar_url: string | null; role: string }

const base = (ws: string) => `/workspaces/${ws}/calendar/events`;

export const calendarApi = {
  list: (ws: string, q: { start?: string; end?: string; project_id?: string; kind?: EventKind; mine?: boolean; limit?: number }) =>
    api.get<{ items: CalendarEvent[]; next_cursor: string | null }>(base(ws), { query: { ...q, mine: q.mine || undefined } }),
  get: (ws: string, id: string) => api.raw<EventDetail>("GET", `${base(ws)}/${id}`),
  create: (ws: string, body: EventInput, idem: string = newIdempotencyKey()) =>
    api.post<EventDetail>(base(ws), body, { idempotencyKey: idem }),
  update: (ws: string, id: string, body: Partial<EventInput>, etag?: string | null) =>
    api.raw<EventDetail>("PATCH", `${base(ws)}/${id}`, { body, etag }),
  remove: (ws: string, id: string) => api.del(`${base(ws)}/${id}`),
  addAttendees: (ws: string, id: string, people: { user_id?: string; email?: string }[]) =>
    api.post<EventDetail>(`${base(ws)}/${id}/attendees`, people),
  respond: (ws: string, id: string, attendeeId: string, response: AttendeeResponse) =>
    api.patch<EventDetail>(`${base(ws)}/${id}/attendees/${attendeeId}`, { response }),
  removeAttendee: (ws: string, id: string, attendeeId: string) => api.del(`${base(ws)}/${id}/attendees/${attendeeId}`),
  addActionItem: (ws: string, id: string, body: { title: string; assignee_id?: string | null; due_date?: string | null }) =>
    api.post<ActionItem>(`${base(ws)}/${id}/action-items`, body, { idempotencyKey: newIdempotencyKey() }),
  removeActionItem: (ws: string, id: string, itemId: string) => api.del(`${base(ws)}/${id}/action-items/${itemId}`),
  members: (ws: string) => api.get<WsMember[]>(`/workspaces/${ws}/members`),
};

/** Query keys: ['workspace', wsId, 'calendar', ...]. */
export const calKeys = {
  all: (ws: string) => ["workspace", ws, "calendar"] as const,
  range: (ws: string, filters: Record<string, unknown>) => ["workspace", ws, "calendar", "events", filters] as const,
  detail: (ws: string, id: string) => ["workspace", ws, "calendar", "event", id] as const,
};

export const RESPONSE_LABEL: Record<AttendeeResponse, string> = {
  pending: "Awaiting reply", accepted: "Going", declined: "Not going", tentative: "Maybe",
};
