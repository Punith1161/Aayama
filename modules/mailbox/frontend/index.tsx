"use client";
import * as React from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { format, formatDistanceToNow } from "date-fns";
import { ArrowLeft, FolderInput, Link2, Mail, MailOpen, PenSquare, Plug, Search, Settings2, Trash2, Wand2 } from "lucide-react";
import {
  Badge, Button, Card, Dialog, DialogContent, DialogFooter, Field, Input, NativeSelect, Textarea, cn,
} from "@aayama/ui";
import {
  ApiError, ErrorState, Icon, LinkedItemsPanel, LoadingRows, PageHeader, KiriEmpty, api, defineModule, toast,
  usePermission, type ModulePageProps, type Project, type ProjectTabProps, type WidgetProps, type WorkspaceInfo,
} from "@aayama/sdk";
import {
  CATEGORIES, CATEGORY_LABEL, mailApi, type Category, type MatchType, type Message, type MessageInput, type RuleField,
} from "./api";
import { MailAccountsDialog, MailAccountsPanel } from "./sync";

const errMsg = (e: unknown, fallback: string) => (e instanceof ApiError ? e.message : fallback);
const key = (ws: WorkspaceInfo, ...rest: unknown[]) => ["workspace", ws.id, "mailbox", ...rest];

function useProjects(ws: WorkspaceInfo, enabled = true) {
  return useQuery({
    queryKey: ["workspace", ws.id, "projects", { status: "" }],
    queryFn: () => api.get<Project[]>(`/workspaces/${ws.id}/projects`),
    enabled: enabled && ws.modules.includes("projects"),
  });
}

// ------------------------------------------------------------------ compose / log
function ComposeDialog({ ws, open, onOpenChange, onLogged }: { ws: WorkspaceInfo; open: boolean; onOpenChange: (o: boolean) => void; onLogged: (m: Message) => void }) {
  const qc = useQueryClient();
  const projects = useProjects(ws, open);
  const empty = { direction: "inbound" as const, from_address: "", to: "", subject: "", body_text: "", received_at: "", category: "", project_id: "" };
  const [f, setF] = React.useState(empty);
  React.useEffect(() => { if (open) setF(empty); }, [open]); // eslint-disable-line react-hooks/exhaustive-deps
  const log = useMutation({
    mutationFn: () => {
      const body: MessageInput = {
        direction: f.direction, from_address: f.from_address.trim(), subject: f.subject, body_text: f.body_text,
        to_addresses: f.to.split(/[,;]/).map((s) => s.trim()).filter(Boolean),
        received_at: f.received_at ? new Date(f.received_at).toISOString() : undefined,
        category: (f.category || undefined) as Category | undefined,
        // "" → let rules route it (field omitted); "none" → private
        ...(f.project_id ? { project_id: f.project_id === "none" ? null : f.project_id } : {}),
      };
      return mailApi.log(ws.id, body);
    },
    onSuccess: (m) => { qc.invalidateQueries({ queryKey: key(ws) }); onOpenChange(false); toast.success(`Logged to ${CATEGORY_LABEL[m.category]}`); onLogged(m); },
    onError: (e) => toast.error(errMsg(e, "Couldn't log this message")),
  });
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) => setF({ ...f, [k]: e.target.value });
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent wide title="Log a message" description="Paste in an email you sent or received. It stays private to you unless you link it to a project.">
        <form className="grid gap-3" onSubmit={(e) => { e.preventDefault(); log.mutate(); }}>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field id="mb-dir" label="Direction">
              <NativeSelect value={f.direction} onChange={set("direction")}><option value="inbound">Received</option><option value="outbound">Sent</option></NativeSelect>
            </Field>
            <Field id="mb-when" label="Date"><Input type="datetime-local" value={f.received_at} onChange={set("received_at")} /></Field>
            <Field id="mb-from" label="From"><Input required value={f.from_address} onChange={set("from_address")} placeholder="name@example.com" autoFocus /></Field>
            <Field id="mb-to" label="To" hint="Separate several with commas"><Input value={f.to} onChange={set("to")} /></Field>
          </div>
          <Field id="mb-subject" label="Subject"><Input maxLength={500} value={f.subject} onChange={set("subject")} /></Field>
          <Field id="mb-body" label="Message"><Textarea rows={6} value={f.body_text} onChange={set("body_text")} /></Field>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field id="mb-cat" label="Category" hint="Automatic uses your rules">
              <NativeSelect value={f.category} onChange={set("category")}>
                <option value="">Automatic</option>
                {CATEGORIES.map((c) => <option key={c.key} value={c.key}>{c.label}</option>)}
              </NativeSelect>
            </Field>
            {ws.modules.includes("projects") && (
              <Field id="mb-proj" label="Project" hint="Project members will be able to read it">
                <NativeSelect value={f.project_id} onChange={set("project_id")}>
                  <option value="">Automatic (rules decide)</option>
                  <option value="none">Private (no project)</option>
                  {(projects.data ?? []).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                </NativeSelect>
              </Field>
            )}
          </div>
          <DialogFooter><Button type="submit" loading={log.isPending} disabled={!f.from_address.trim()}>Log message</Button></DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

// ------------------------------------------------------------------ rules
const FIELD_LABEL: Record<RuleField, string> = { from: "Sender", subject: "Subject", body: "Message", folder: "Folder / label" };

function RulesDialog({ ws, open, onOpenChange }: { ws: WorkspaceInfo; open: boolean; onOpenChange: (o: boolean) => void }) {
  const qc = useQueryClient();
  const canCreate = usePermission("mail.create");
  const canDelete = usePermission("mail.delete");
  const canUpdate = usePermission("mail.update");
  const hasProjects = ws.modules.includes("projects");
  const rules = useQuery({ queryKey: key(ws, "rules"), queryFn: () => mailApi.rules(ws.id), enabled: open });
  const projects = useProjects(ws, open && canCreate);
  const clients = useQuery({ queryKey: key(ws, "client-emails"), queryFn: () => mailApi.clientEmails(ws.id),
    enabled: open && canCreate && hasProjects && ws.modules.includes("clients") });
  const empty = { field: "from" as RuleField, match_type: "contains" as MatchType, contains: "", category: "" as Category | "", project_id: "" };
  const [f, setF] = React.useState(empty);
  const valid = !!f.contains.trim() && (!!f.category || !!f.project_id);
  const add = useMutation({
    mutationFn: () => mailApi.addRule(ws.id, {
      field: f.field, match_type: f.match_type, contains: f.contains.trim(), category: f.category || null,
      project_id: f.project_id || null, position: (rules.data?.length ?? 0),
    }),
    onSuccess: (r) => {
      setF({ ...f, contains: "" }); qc.invalidateQueries({ queryKey: key(ws, "rules") });
      toast.success(r.project_name ? `New mail matching “${r.contains}” will go to ${r.project_name}` : "Rule added");
    },
    onError: (e) => toast.error(errMsg(e, "Couldn't add the rule")),
  });
  const remove = useMutation({
    mutationFn: (id: string) => mailApi.removeRule(ws.id, id),
    onSuccess: () => qc.invalidateQueries({ queryKey: key(ws, "rules") }),
    onError: (e) => toast.error(errMsg(e, "Couldn't delete the rule")),
  });
  const apply = useMutation({
    mutationFn: () => mailApi.applyRules(ws.id),
    onSuccess: (r) => {
      qc.invalidateQueries({ queryKey: key(ws) });
      toast.success(r.linked || r.categorised
        ? `Filed ${r.linked} message${r.linked === 1 ? "" : "s"} into projects and sorted ${r.categorised}`
        : `Checked ${r.scanned} messages. Nothing to change.`);
    },
    onError: (e) => toast.error(errMsg(e, "Couldn't apply the rules")),
  });
  const fromClient = (email: string) => { if (email) setF({ ...f, field: "from", match_type: "contains", contains: email }); };
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent wide title="Sorting rules" description="Rules run in order on new mail (synced or logged). The first matching rule with a category sorts it; the first matching rule with a project files it there. Rules are personal.">
        {rules.isLoading ? <LoadingRows rows={2} /> : rules.error ? <ErrorState error={rules.error} retry={rules.refetch} /> : (
          (rules.data ?? []).length === 0 ? <p className="text-sm text-[var(--muted)]">No rules yet. Everything lands in Inbox, unfiled. Tip: “Sender contains @yourclient.com → move to project” files a client's mail automatically.</p> : (
            <ol className="grid gap-2">
              {rules.data!.map((r, i) => (
                <li key={r.id} className="flex items-center gap-2 rounded-md border border-[var(--border)] px-3 py-2 text-sm">
                  <span className="w-5 shrink-0 text-right text-xs tabular-nums text-[var(--muted)]">{i + 1}.</span>
                  <span className="flex min-w-0 flex-1 flex-wrap items-center gap-1">
                    If <strong>{FIELD_LABEL[r.field]}</strong> {r.match_type === "equals" ? "is" : "contains"} <span className="min-w-0 [overflow-wrap:anywhere]">“{r.contains}”</span> →
                    {r.category && <Badge>{CATEGORY_LABEL[r.category]}</Badge>}
                    {r.project_id && <Badge tone="accent" title={r.project_name ?? "Project"}><FolderInput className="size-3" aria-hidden /> <span className="min-w-0 truncate">{r.project_name ?? "Project"}</span></Badge>}
                  </span>
                  {canDelete && <Button variant="ghost" size="icon-sm" className="shrink-0" aria-label={`Delete rule ${r.contains}`} onClick={() => remove.mutate(r.id)}><Trash2 /></Button>}
                </li>
              ))}
            </ol>
          )
        )}
        {canCreate && (
          <form className="grid gap-2 rounded-md border border-[var(--border)] p-3" onSubmit={(e) => { e.preventDefault(); if (valid) add.mutate(); }}>
            {(clients.data ?? []).length > 0 && (
              <Field id="rule-client" label="Start from a client" hint="Fills in the client's email address">
                <NativeSelect value="" onChange={(e) => fromClient(e.target.value)}>
                  <option value="">Choose a client…</option>
                  {clients.data!.map((c) => <option key={c.client_id} value={c.email}>{c.name} — {c.email}</option>)}
                </NativeSelect>
              </Field>
            )}
            <div className="grid gap-2 sm:grid-cols-[9rem_8rem_1fr]">
              <Field id="rule-field" label="If"><NativeSelect value={f.field} onChange={(e) => setF({ ...f, field: e.target.value as RuleField, match_type: e.target.value === "folder" ? "equals" : f.match_type })}>
                <option value="from">Sender</option><option value="subject">Subject</option><option value="body">Message</option><option value="folder">Folder / label</option>
              </NativeSelect></Field>
              <Field id="rule-match" label="Match"><NativeSelect value={f.match_type} onChange={(e) => setF({ ...f, match_type: e.target.value as MatchType })}>
                <option value="contains">contains</option><option value="equals">is exactly</option>
              </NativeSelect></Field>
              <Field id="rule-contains" label="Text"><Input maxLength={200} value={f.contains} onChange={(e) => setF({ ...f, contains: e.target.value })}
                placeholder={f.field === "folder" ? "Clients/Acme" : f.field === "from" ? "@acmeclient.com" : "invoice"} /></Field>
            </div>
            <div className="grid gap-2 sm:grid-cols-[1fr_1fr_auto] sm:items-end">
              <Field id="rule-cat" label="Category"><NativeSelect value={f.category} onChange={(e) => setF({ ...f, category: e.target.value as Category | "" })}>
                <option value="">Don't change</option>
                {CATEGORIES.map((c) => <option key={c.key} value={c.key}>{c.label}</option>)}
              </NativeSelect></Field>
              {hasProjects ? (
                <Field id="rule-proj" label="Move to project" hint="Project members can read filed mail">
                  <NativeSelect value={f.project_id} onChange={(e) => setF({ ...f, project_id: e.target.value })}>
                    <option value="">No project</option>
                    {(projects.data ?? []).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                  </NativeSelect>
                </Field>
              ) : <span />}
              <Button type="submit" loading={add.isPending} disabled={!valid}>Add rule</Button>
            </div>
            {!f.category && !f.project_id && f.contains.trim() && <p className="text-xs text-[var(--muted)]">Choose a category, a project, or both.</p>}
          </form>
        )}
        {canUpdate && (rules.data ?? []).length > 0 && (
          <DialogFooter>
            <Button variant="secondary" loading={apply.isPending} onClick={() => apply.mutate()}><Wand2 /> Apply to existing messages</Button>
          </DialogFooter>
        )}
      </DialogContent>
    </Dialog>
  );
}

// ------------------------------------------------------------------ reader
function Reader({ ws, id, onBack, onDeleted }: { ws: WorkspaceInfo; id: string; onBack: () => void; onDeleted: () => void }) {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: key(ws, "message", id), queryFn: () => mailApi.get(ws.id, id) });
  const m = q.data;
  const projects = useProjects(ws, !!m?.is_mine);
  const canUpdate = usePermission("mail.update");
  const canDelete = usePermission("mail.delete");
  const update = useMutation({
    mutationFn: (body: { category?: Category; is_read?: boolean; project_id?: string | null }) => mailApi.update(ws.id, id, body),
    onMutate: async (body) => {
      await qc.cancelQueries({ queryKey: key(ws, "message", id) });
      const prev = qc.getQueryData<Message>(key(ws, "message", id));
      if (prev && body.project_id === undefined) qc.setQueryData<Message>(key(ws, "message", id), { ...prev, ...body } as Message);
      return { prev };
    },
    onError: (e, _b, ctx) => { if (ctx?.prev) qc.setQueryData(key(ws, "message", id), ctx.prev); toast.error(errMsg(e, "Couldn't update the message")); },
    onSettled: () => qc.invalidateQueries({ queryKey: key(ws) }),
  });
  const del = useMutation({
    mutationFn: () => mailApi.remove(ws.id, id),
    onSuccess: () => { qc.invalidateQueries({ queryKey: key(ws) }); onDeleted(); toast.success("Message deleted"); },
    onError: (e) => toast.error(errMsg(e, "Couldn't delete")),
  });
  // Opening an unread message of mine marks it read.
  const markedRef = React.useRef<string | null>(null);
  React.useEffect(() => {
    if (m && m.is_mine && !m.is_read && canUpdate && markedRef.current !== m.id) { markedRef.current = m.id; update.mutate({ is_read: true }); }
  }, [m, canUpdate]); // eslint-disable-line react-hooks/exhaustive-deps
  if (q.isLoading) return <div className="p-4"><LoadingRows rows={5} /></div>;
  if (q.error || !m) return <div className="p-4"><ErrorState error={q.error} retry={q.refetch} /></div>;
  const editable = m.is_mine && canUpdate;
  return (
    <article className="grid min-w-0 content-start gap-4 p-4" aria-labelledby="mb-subject-h">
      <Button variant="ghost" size="sm" className="w-fit lg:hidden" onClick={onBack}><ArrowLeft /> Back to list</Button>
      <header className="grid min-w-0 gap-1">
        <h2 id="mb-subject-h" className="text-lg font-semibold leading-snug [overflow-wrap:anywhere]">{m.subject || "(no subject)"}</h2>
        <p className="text-sm [overflow-wrap:anywhere]"><span className="text-[var(--muted)]">{m.direction === "inbound" ? "From" : "Sent by"}</span> {m.from_address}</p>
        {m.to_addresses.length > 0 && <p className="line-clamp-3 text-sm [overflow-wrap:anywhere]" title={m.to_addresses.join(", ")}><span className="text-[var(--muted)]">To</span> {m.to_addresses.join(", ")}</p>}
        <p className="text-xs text-[var(--muted)] [overflow-wrap:anywhere]">
          <time dateTime={m.received_at}>{format(new Date(m.received_at), "PPpp")}</time>
          {m.source !== "manual" && ` · synced from ${m.source === "gmail" ? "Gmail" : "Hostinger Mail"}${m.source_folder ? ` (${m.source_folder})` : ""}`}
          {!m.is_mine && m.owner_name ? ` · ${m.source === "manual" ? "logged" : "synced"} by ${m.owner_name}` : ""}
        </p>
      </header>
      {editable ? (
        <div className="flex flex-wrap items-end gap-2">
          <div className="grid gap-1">
            <label htmlFor="mb-move" className="text-xs text-[var(--muted)]">Category</label>
            <NativeSelect id="mb-move" className="w-36" value={m.category} onChange={(e) => update.mutate({ category: e.target.value as Category })}>
              {CATEGORIES.map((c) => <option key={c.key} value={c.key}>{c.label}</option>)}
            </NativeSelect>
          </div>
          {ws.modules.includes("projects") && (
            <div className="grid gap-1">
              <label htmlFor="mb-link" className="text-xs text-[var(--muted)]">Project</label>
              <NativeSelect id="mb-link" className="w-48 max-w-full" value={m.project_id ?? ""}
                onChange={(e) => update.mutate({ project_id: e.target.value || null }, { onSuccess: (r) => toast.success(r.project_id ? `Linked to ${r.project_name}. Project members can read it now.` : "Unlinked. Only you can read it now.") })}>
                <option value="">Private (no project)</option>
                {(projects.data ?? []).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
              </NativeSelect>
            </div>
          )}
          <Button variant="secondary" size="sm" onClick={() => update.mutate({ is_read: !m.is_read })}>
            {m.is_read ? <><Mail /> Mark unread</> : <><MailOpen /> Mark read</>}
          </Button>
          {canDelete && <Button variant="ghost" size="sm" className="text-[var(--danger)]" onClick={() => confirm("Delete this message?") && del.mutate()}><Trash2 /> Delete</Button>}
        </div>
      ) : (
        <p className="flex min-w-0 flex-wrap items-center gap-2 text-sm"><Badge>{CATEGORY_LABEL[m.category]}</Badge>{m.project_name && <Badge tone="accent" title={m.project_name}><Link2 className="size-3" /> <span className="min-w-0 truncate">{m.project_name}</span></Badge>}</p>
      )}
      <div className="whitespace-pre-wrap rounded-md [overflow-wrap:anywhere] bg-[var(--surface-2)] p-4 text-sm">{m.body_text || <span className="text-[var(--muted)]">No message body.</span>}</div>
      <LinkedItemsPanel workspace={ws} entity={{ type: "mail", id: m.id }} canEdit={editable} />
    </article>
  );
}

function MessageList({ items, selected, onSelect }: { items: Message[]; selected: string | null; onSelect: (id: string) => void }) {
  return (
    <ul className="divide-y divide-[var(--border)]" aria-label="Messages">
      {items.map((m) => (
        <li key={m.id}>
          <button type="button" onClick={() => onSelect(m.id)} aria-current={selected === m.id ? "true" : undefined}
            className={cn("grid w-full gap-0.5 px-3 py-2.5 text-left hover:bg-[var(--surface-2)] focus-visible:bg-[var(--surface-2)] focus-visible:outline-none",
              selected === m.id && "bg-[var(--accent-soft)]")}>
            <span className="flex items-center gap-2">
              {!m.is_read && <span className="size-2 shrink-0 rounded-full bg-[var(--accent)]" aria-label="Unread" />}
              <span title={m.direction === "outbound" ? m.to_addresses.join(", ") : m.from_address} className={cn("min-w-0 flex-1 truncate text-sm", !m.is_read && "font-semibold")}>{m.direction === "outbound" ? `To: ${m.to_addresses[0] ?? "—"}` : m.from_address}</span>
              <time className="shrink-0 whitespace-nowrap text-xs text-[var(--muted)]" dateTime={m.received_at}>{formatDistanceToNow(new Date(m.received_at), { addSuffix: true })}</time>
            </span>
            <span title={m.subject || undefined} className={cn("min-w-0 truncate text-sm", m.is_read && "text-[var(--muted)]")}>{m.subject || "(no subject)"}</span>
            {m.project_name && <span className="flex min-w-0"><Badge tone="accent" className="max-w-full truncate"><Link2 className="size-3 shrink-0" aria-hidden /> <span className="truncate">{m.project_name}</span></Badge></span>}
          </button>
        </li>
      ))}
    </ul>
  );
}

// ------------------------------------------------------------------ page (three panes → one pane on phones)
function MailboxPage({ workspace: ws, searchParams }: ModulePageProps) {
  const router = useRouter();
  const pathname = usePathname();
  const category = (searchParams.get("category") as Category | null) ?? "inbox";
  const selected = searchParams.get("mail");
  const canCreate = usePermission("mail.create");
  const [q, setQ] = React.useState("");
  const [debounced, setDebounced] = React.useState("");
  React.useEffect(() => { const t = setTimeout(() => setDebounced(q.trim()), 250); return () => clearTimeout(t); }, [q]);
  const [compose, setCompose] = React.useState(false);
  const [rules, setRules] = React.useState(false);
  const [accounts, setAccounts] = React.useState(false);
  const projectFilter = searchParams.get("project");
  const projects = useProjects(ws);
  const setParams = (p: Record<string, string | null>) => {
    const next = new URLSearchParams(searchParams.toString());
    for (const [k, v] of Object.entries(p)) { if (v) next.set(k, v); else next.delete(k); }
    const qs = next.toString();
    router.replace(`${pathname}${qs ? `?${qs}` : ""}`, { scroll: false });
  };
  const counts = useQuery({ queryKey: key(ws, "counts"), queryFn: () => mailApi.counts(ws.id) });
  // A project filter shows everything filed into that project (any category); search spans all categories.
  const useCategory = !debounced && !projectFilter;
  const list = useInfiniteQuery({
    queryKey: key(ws, "list", { category: useCategory ? category : null, q: debounced, project: projectFilter }),
    queryFn: ({ pageParam }) => mailApi.list(ws.id, {
      category: useCategory ? category : undefined, q: debounced || undefined, projectId: projectFilter ?? undefined, cursor: pageParam,
    }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.next_cursor ?? undefined,
  });
  const items = list.data?.pages.flatMap((p) => p.items) ?? [];
  const countOf = (c: Category) => counts.data?.categories.find((x) => x.category === c);

  return (
    <>
      <PageHeader title="Mailbox" icon="mail" description="Your mail is private to you until a rule or you file it into a project."
        actions={<>
          <Button variant="secondary" onClick={() => setAccounts(true)}><Plug /> Accounts</Button>
          <Button variant="secondary" onClick={() => setRules(true)}><Settings2 /> Rules</Button>
          {canCreate && <Button onClick={() => setCompose(true)}><PenSquare /> Log message</Button>}
        </>} />
      <Card className="grid min-h-[60vh] overflow-hidden lg:grid-cols-[13rem_minmax(16rem,22rem)_minmax(0,1fr)]">
        {/* categories: sidebar on desktop, select on phone */}
        <nav aria-label="Mail categories" className={cn("border-b border-[var(--border)] p-2 lg:border-b-0 lg:border-r", selected && "hidden lg:block")}>
          <label htmlFor="mb-cat-mobile" className="sr-only">Category</label>
          <NativeSelect id="mb-cat-mobile" className="lg:hidden" value={category} onChange={(e) => setParams({ category: e.target.value, mail: null, project: null })}>
            {CATEGORIES.map((c) => <option key={c.key} value={c.key}>{c.label}{countOf(c.key)?.unread ? ` (${countOf(c.key)!.unread})` : ""}</option>)}
          </NativeSelect>
          <ul className="hidden gap-0.5 lg:grid">
            {CATEGORIES.map((c) => (
              <li key={c.key}>
                <button type="button" onClick={() => { setQ(""); setParams({ category: c.key, mail: null, project: null }); }} aria-current={category === c.key && useCategory ? "page" : undefined}
                  className={cn("flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-sm hover:bg-[var(--surface-2)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]",
                    category === c.key && useCategory && "bg-[var(--accent-soft)] text-[var(--accent-strong)]")}>
                  <Icon name={c.icon} className="shrink-0" /><span className="min-w-0 flex-1 truncate text-left">{c.label}</span>
                  {!!countOf(c.key)?.unread && <span className="shrink-0 text-xs font-semibold tabular-nums">{countOf(c.key)!.unread}<span className="sr-only"> unread</span></span>}
                </button>
              </li>
            ))}
          </ul>
          <MailAccountsPanel ws={ws} onManage={() => setAccounts(true)} />
        </nav>

        <section aria-label="Message list" className={cn("min-w-0 border-b border-[var(--border)] lg:border-b-0 lg:border-r", selected && "hidden lg:block")}>
          <div className="relative border-b border-[var(--border)] p-2">
            <label htmlFor="mb-search" className="sr-only">Search subject or sender</label>
            <Search className="pointer-events-none absolute left-4 top-4.5 size-4 text-[var(--muted)]" aria-hidden />
            <Input id="mb-search" className="pl-8" placeholder="Search subject or sender" value={q} onChange={(e) => setQ(e.target.value)} />
            {ws.modules.includes("projects") && (projects.data ?? []).length > 0 && (
              <>
                <label htmlFor="mb-project-filter" className="sr-only">Filter by project</label>
                <NativeSelect id="mb-project-filter" className="mt-2" value={projectFilter ?? ""} onChange={(e) => setParams({ project: e.target.value || null, mail: null })}>
                  <option value="">My mail ({CATEGORY_LABEL[category]})</option>
                  {projects.data!.map((p) => <option key={p.id} value={p.id}>Project: {p.name}</option>)}
                </NativeSelect>
              </>
            )}
          </div>
          {list.isLoading ? <div className="p-3"><LoadingRows rows={6} /></div> : list.error ? <div className="p-3"><ErrorState error={list.error} retry={list.refetch} /></div> : items.length === 0 ? (
            <div className="p-3">
              {debounced ? <KiriEmpty title="No messages match" icon="search" /> : projectFilter ? (
                <KiriEmpty title="No mail filed into this project yet" icon="mail"
                  description="Add a rule like “Sender contains @client.com → move to project”, or open a message and choose the project."
                  action={<Button variant="secondary" onClick={() => setRules(true)}><Settings2 /> Rules</Button>} />
              ) : (
                <KiriEmpty title={`Nothing in ${CATEGORY_LABEL[category]}`} icon="mail"
                  description={canCreate ? "Sync a connected mail account, or log an important email to keep it with your work." : "Messages you can read appear here."}
                  action={canCreate && category === "inbox" ? <Button onClick={() => setCompose(true)}><PenSquare /> Log a message</Button> : undefined} />
              )}
            </div>
          ) : (
            <>
              <MessageList items={items} selected={selected} onSelect={(id) => setParams({ mail: id })} />
              {list.hasNextPage && <div className="p-2 text-center"><Button variant="ghost" size="sm" loading={list.isFetchingNextPage} onClick={() => list.fetchNextPage()}>Load more</Button></div>}
            </>
          )}
        </section>

        <section aria-label="Reader" className={cn("min-w-0", !selected && "hidden lg:block")}>
          {selected ? <Reader key={selected} ws={ws} id={selected} onBack={() => setParams({ mail: null })} onDeleted={() => setParams({ mail: null })} /> : (
            <div className="grid h-full place-items-center p-6 text-center text-sm text-[var(--muted)]"><p>Select a message to read it.</p></div>
          )}
        </section>
      </Card>
      <ComposeDialog ws={ws} open={compose} onOpenChange={setCompose} onLogged={(m) => setParams({ category: m.category, mail: m.id })} />
      <RulesDialog ws={ws} open={rules} onOpenChange={setRules} />
      <MailAccountsDialog ws={ws} open={accounts} onOpenChange={setAccounts} />
    </>
  );
}

function ProjectMail({ workspace: ws, project }: ProjectTabProps) {
  const [selected, setSelected] = React.useState<string | null>(null);
  const list = useQuery({ queryKey: key(ws, "project", project.id), queryFn: () => mailApi.list(ws.id, { projectId: project.id, limit: 100 }) });
  if (list.isLoading) return <LoadingRows rows={4} />;
  if (list.error) return <ErrorState error={list.error} retry={list.refetch} />;
  const items = list.data?.items ?? [];
  if (!items.length) return <KiriEmpty title="No messages linked yet" icon="mail" description="Open a message in your Mailbox and choose this project, or add a Mailbox rule (sender, subject or folder) that files a client's mail here automatically." />;
  return (
    <Card className="grid overflow-hidden lg:grid-cols-[minmax(16rem,22rem)_minmax(0,1fr)]">
      <div className={cn("border-b border-[var(--border)] lg:border-b-0 lg:border-r", selected && "hidden lg:block")}>
        <MessageList items={items} selected={selected} onSelect={setSelected} />
      </div>
      <div className={cn("min-w-0", !selected && "hidden lg:block")}>
        {selected ? <Reader key={selected} ws={ws} id={selected} onBack={() => setSelected(null)} onDeleted={() => setSelected(null)} />
          : <p className="p-6 text-center text-sm text-[var(--muted)]">Select a message to read it.</p>}
      </div>
    </Card>
  );
}

function UnreadWidget({ workspace: ws }: WidgetProps) {
  const counts = useQuery({ queryKey: key(ws, "counts"), queryFn: () => mailApi.counts(ws.id) });
  const latest = useQuery({ queryKey: key(ws, "unread-latest"), queryFn: () => mailApi.list(ws.id, { unread: true, limit: 5 }) });
  if (counts.isLoading || latest.isLoading) return <LoadingRows rows={3} />;
  if (counts.error || latest.error) return <ErrorState error={counts.error ?? latest.error} retry={() => { counts.refetch(); latest.refetch(); }} />;
  const items = (latest.data?.items ?? []).filter((m) => m.category !== "archived");
  return (
    <div className="grid gap-3">
      <p className="text-sm"><span className="text-2xl font-semibold tabular-nums">{counts.data?.unread ?? 0}</span> <span className="text-[var(--muted)]">unread</span></p>
      {items.length === 0 ? <p className="text-sm text-[var(--muted)]">You're all caught up. <Link className="underline" href={`/w/${ws.slug}/mailbox`}>Open Mailbox</Link></p> : (
        <ul className="grid gap-2">
          {items.map((m) => (
            <li key={m.id} className="grid min-w-0 text-sm">
              <Link href={`/w/${ws.slug}/mailbox?category=${m.category}&mail=${m.id}`} className="truncate font-medium hover:underline" title={m.subject || undefined}>{m.subject || "(no subject)"}</Link>
              <span className="truncate text-xs text-[var(--muted)]" title={m.from_address}>{m.from_address}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export default defineModule({
  key: "mailbox",
  pages: { mailbox: MailboxPage },
  widgets: { "mailbox.unread": UnreadWidget },
  projectTabs: [{ key: "mail", label: "Mail", order: 45, Component: ProjectMail }],
});
