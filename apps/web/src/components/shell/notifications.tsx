"use client";
import * as React from "react";
import { useRouter } from "next/navigation";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { formatDistanceToNow } from "date-fns";
import {
  AtSign, Bell, Check, CheckCheck, Clock, Folder, Hand, MessageSquare, Receipt, RefreshCw, UserMinus, UserPlus, Zap,
} from "lucide-react";
import { Avatar, Button, Popover, PopoverContent, PopoverTrigger, cn } from "@aayama/ui";
import { api } from "@/sdk/api";
import { KiriEmpty } from "@/sdk/components";
import { useMe } from "@/sdk/hooks";

export interface AppNotification {
  id: string;
  type: string;
  title: string;
  body: string;
  link: string | null;
  workspace_id: string | null;
  workspace_slug: string | null;
  created_at: string;
  read_at: string | null;
  read?: boolean;
  actor: { id: string; display_name: string; avatar_url: string | null } | null;
}
interface NotificationsPage { items: AppNotification[]; unread: number }

const KEY = ["notifications"] as const;
type IconC = React.ComponentType<{ className?: string; "aria-hidden"?: boolean }>;

/** Icon + tone by notification type; unknown types get a generic bell. */
export function notificationVisual(type: string): { icon: IconC; tone: "danger" | "accent" | "muted" } {
  switch (type) {
    case "task.assigned": return { icon: UserPlus, tone: "accent" };
    case "task.unassigned": return { icon: UserMinus, tone: "muted" };
    case "task.completed": return { icon: Check, tone: "accent" };
    case "task.status_changed": return { icon: RefreshCw, tone: "muted" };
    case "task.mentioned": return { icon: AtSign, tone: "accent" };
    case "task.commented": return { icon: MessageSquare, tone: "muted" };
    case "task.due_soon": return { icon: Clock, tone: "muted" };
    case "task.overdue": return { icon: Clock, tone: "danger" };
    case "task.accepted": return { icon: Hand, tone: "accent" };
    case "project.member_added":
    case "project.ownership": return { icon: Folder, tone: "accent" };
    case "org.join_request": return { icon: UserPlus, tone: "muted" };
  }
  if (type.startsWith("reimbursement.")) return { icon: Receipt, tone: "muted" };
  if (type.startsWith("automation")) return { icon: Zap, tone: "muted" };
  if (/comment/.test(type)) return { icon: MessageSquare, tone: "muted" };
  return { icon: Bell, tone: "muted" };
}

const isRead = (n: AppNotification) => n.read ?? !!n.read_at;

export function Notifications() {
  const qc = useQueryClient();
  const router = useRouter();
  const [open, setOpen] = React.useState(false);
  const { data: me } = useMe();
  const multiWorkspace = (me?.workspaces.length ?? 0) > 1;
  const { data, isLoading } = useQuery({
    queryKey: KEY,
    queryFn: () => api.get<NotificationsPage>("/notifications", { query: { limit: 30 } }),
    refetchInterval: 30_000,
    refetchOnWindowFocus: true,
  });

  // Optimistically flip read state so the dot and badge react instantly.
  const markLocal = (ids: string[] | null) => {
    const prev = qc.getQueryData<NotificationsPage>(KEY);
    if (!prev) return prev;
    const now = new Date().toISOString();
    const items = prev.items.map((n) => (!isRead(n) && (ids === null || ids.includes(n.id)) ? { ...n, read: true, read_at: now } : n));
    qc.setQueryData<NotificationsPage>(KEY, { items, unread: ids === null ? 0 : Math.max(0, prev.unread - prev.items.filter((n) => !isRead(n) && ids.includes(n.id)).length) });
    return prev;
  };
  const markOne = useMutation({
    mutationFn: (id: string) => api.post(`/notifications/${id}/read`),
    onMutate: (id) => ({ prev: markLocal([id]) }),
    onError: (_e, _id, ctx) => { if (ctx?.prev) qc.setQueryData(KEY, ctx.prev); },
    onSettled: () => qc.invalidateQueries({ queryKey: KEY }),
  });
  const markAll = useMutation({
    mutationFn: () => api.post("/notifications/read", {}),
    onMutate: () => ({ prev: markLocal(null) }),
    onError: (_e, _v, ctx) => { if (ctx?.prev) qc.setQueryData(KEY, ctx.prev); },
    onSettled: () => qc.invalidateQueries({ queryKey: KEY }),
  });

  const openItem = (n: AppNotification) => {
    if (!isRead(n)) markOne.mutate(n.id);
    if (!n.link) return;
    setOpen(false);
    if (/^https?:\/\//.test(n.link)) window.location.assign(n.link);
    else router.push(n.link);
  };

  const items = data?.items ?? [];
  const unread = data?.unread ?? 0;
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button variant="ghost" size="icon" aria-label={unread ? `Notifications, ${unread} unread` : "Notifications"} className="relative">
          <Bell />
          {unread > 0 && (
            <span className="absolute right-1.5 top-1.5 grid min-w-4 place-items-center" aria-hidden>
              {/* a brief ping when the unread count changes, never a perpetual loop */}
              <span key={unread} className="absolute inset-0 rounded-full bg-[var(--highlight)] motion-safe:animate-[aay-ping_1.1s_ease-out_2]" />
              <span className="relative h-4 min-w-4 rounded-full bg-[var(--highlight)] px-1 text-[10px] font-semibold leading-4 text-[var(--bg)] ring-2 ring-[var(--bg)]">
                {unread > 99 ? "99+" : unread}
              </span>
            </span>
          )}
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-[min(24rem,calc(100vw-1.5rem))] p-0">
        <div className="flex items-center justify-between gap-2 border-b border-[var(--border)] px-3 py-2">
          <p className="text-sm font-semibold tracking-[-0.005em]" id="notif-heading">
            Notifications{unread > 0 && <span className="ml-1.5 font-normal text-[var(--muted)]">{unread} unread</span>}
          </p>
          {unread > 0 && (
            <Button variant="ghost" size="sm" onClick={() => markAll.mutate()} disabled={markAll.isPending}>
              <CheckCheck /> Mark all as read
            </Button>
          )}
        </div>
        {isLoading ? (
          <p className="p-4 text-center text-sm text-[var(--muted)]">Loading…</p>
        ) : items.length === 0 ? (
          <div className="p-3 [&>div]:border-0 [&>div]:py-8">
            <KiriEmpty icon="inbox" title="You're all caught up" description="Assignments, comments and due dates will show up here." />
          </div>
        ) : (
          <ul className="max-h-[min(28rem,70vh)] overflow-y-auto" aria-labelledby="notif-heading">
            {items.map((n) => {
              const read = isRead(n);
              const { icon: TypeIcon, tone } = notificationVisual(n.type);
              const when = formatDistanceToNow(new Date(n.created_at), { addSuffix: true });
              return (
                <li key={n.id} className="border-b border-[var(--border)] last:border-0">
                  <button type="button" onClick={() => openItem(n)}
                    aria-label={`${read ? "" : "Unread: "}${n.title}${n.body ? `. ${n.body}` : ""}. ${when}`}
                    className={cn("flex w-full items-start gap-3 px-3 py-2.5 text-left transition-colors duration-150 hover:bg-[var(--surface-2)] focus-visible:bg-[var(--surface-2)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--ring)] motion-reduce:transition-none",
                      !read && "bg-[var(--accent-soft)]/40")}>
                    <span className="relative mt-0.5 shrink-0" aria-hidden>
                      {n.actor ? (
                        <>
                          <Avatar name={n.actor.display_name} src={n.actor.avatar_url} size={30} />
                          <span className={cn("absolute -bottom-1 -right-1 grid size-4 place-items-center rounded-full bg-[var(--surface)] ring-1 ring-[var(--border)]",
                            tone === "danger" ? "text-[var(--danger)]" : tone === "accent" ? "text-[var(--accent)]" : "text-[var(--muted)]")}>
                            <TypeIcon className="size-2.5" />
                          </span>
                        </>
                      ) : (
                        <span className={cn("grid size-[30px] place-items-center rounded-full",
                          tone === "danger" ? "bg-[var(--danger-soft)] text-[var(--danger)]" : tone === "accent" ? "bg-[var(--accent-soft)] text-[var(--accent-strong)]" : "bg-[var(--surface-2)] text-[var(--muted)]")}>
                          <TypeIcon className="size-4" />
                        </span>
                      )}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className={cn("line-clamp-2 text-sm", read ? "text-[var(--fg-2)]" : "font-semibold text-[var(--fg)]")}>{n.title}</span>
                      {n.body && <span className="mt-0.5 line-clamp-2 block text-xs text-[var(--muted)]">{n.body}</span>}
                      <span className="mt-0.5 block text-[11px] text-[var(--muted)]">
                        {when}{multiWorkspace && n.workspace_slug ? ` · ${n.workspace_slug}` : ""}
                      </span>
                    </span>
                    {!read && <span className="mt-2 size-2 shrink-0 rounded-full bg-[var(--accent)]" aria-hidden />}
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </PopoverContent>
    </Popover>
  );
}
