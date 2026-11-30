"use client";
import * as React from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { LayoutGrid, List, Mail, Phone, Plus, Search, Trash2, Upload } from "lucide-react";
import {
  Avatar, Badge, Button, Card, Dialog, DialogContent, DialogFooter, Field, Input, NativeSelect, Textarea, cn,
} from "@aayama/ui";
import {
  ActivityFeed, ApiError, ErrorState, LinkedItemsPanel, LoadingRows, PageHeader, KiriEmpty, api, defineModule,
  newIdempotencyKey, toast, usePermission, type ModulePageProps, type WidgetProps, type WorkspaceInfo,
} from "@aayama/sdk";
import { csvToRows, parseCsv, peopleApi, type ImportResult, type Person, type PersonInput } from "./api";

const errMsg = (e: unknown, fallback: string) => (e instanceof ApiError ? e.message : fallback);
type View = "cards" | "table";
const VIEW_KEY = "aayama.people.view";

// ------------------------------------------------------------------ form
function PersonForm({ ws, initial, onSubmit, pending, submitLabel }: {
  ws: WorkspaceInfo; initial?: Person; pending: boolean; submitLabel: string; onSubmit: (body: PersonInput) => void;
}) {
  const [f, setF] = React.useState({
    full_name: initial?.full_name ?? "", email: initial?.email ?? "", phone: initial?.phone ?? "", company: initial?.company ?? "",
    title: initial?.title ?? "", tags: initial?.tags.join(", ") ?? "", notes: initial?.notes ?? "", linked_user_id: initial?.linked_user_id ?? "",
  });
  const membersQ = useQuery({
    queryKey: ["workspace", ws.id, "members"],
    queryFn: () => api.get<{ user_id: string; display_name: string; email?: string }[]>(`/workspaces/${ws.id}/members`),
  });
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) => setF({ ...f, [k]: e.target.value });
  return (
    <form className="grid gap-3" onSubmit={(e) => {
      e.preventDefault();
      onSubmit({
        full_name: f.full_name.trim(), email: f.email.trim() || null, phone: f.phone, company: f.company, title: f.title, notes: f.notes,
        tags: f.tags.split(",").map((t) => t.trim()).filter(Boolean), linked_user_id: f.linked_user_id || null,
      });
    }}>
      <Field id="pp-name" label="Full name"><Input required maxLength={200} value={f.full_name} onChange={set("full_name")} autoFocus /></Field>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field id="pp-email" label="Email"><Input type="email" maxLength={320} value={f.email} onChange={set("email")} /></Field>
        <Field id="pp-phone" label="Phone"><Input type="tel" maxLength={50} value={f.phone} onChange={set("phone")} /></Field>
        <Field id="pp-company" label="Company"><Input maxLength={200} value={f.company} onChange={set("company")} /></Field>
        <Field id="pp-title" label="Title"><Input maxLength={200} value={f.title} onChange={set("title")} /></Field>
      </div>
      <Field id="pp-tags" label="Tags" hint="Comma separated, e.g. client, vip"><Input value={f.tags} onChange={set("tags")} /></Field>
      <Field id="pp-user" label="Linked account" hint="Optional: the workspace member this contact is.">
        <NativeSelect value={f.linked_user_id} onChange={set("linked_user_id")}>
          <option value="">Not linked</option>
          {(membersQ.data ?? []).map((m) => <option key={m.user_id} value={m.user_id}>{m.display_name}</option>)}
        </NativeSelect>
      </Field>
      <Field id="pp-notes" label="Notes"><Textarea rows={3} maxLength={5000} value={f.notes} onChange={set("notes")} /></Field>
      <DialogFooter><Button type="submit" loading={pending} disabled={!f.full_name.trim()}>{submitLabel}</Button></DialogFooter>
    </form>
  );
}

function NewPersonDialog({ ws, open, onOpenChange }: { ws: WorkspaceInfo; open: boolean; onOpenChange: (o: boolean) => void }) {
  const qc = useQueryClient();
  const [idem, setIdem] = React.useState(newIdempotencyKey);
  const create = useMutation({
    mutationFn: (body: PersonInput) => peopleApi.create(ws.id, body, idem),
    onSuccess: (p) => { qc.invalidateQueries({ queryKey: ["workspace", ws.id, "people"] }); onOpenChange(false); setIdem(newIdempotencyKey()); toast.success(`Added ${p.full_name}`); },
    onError: (e) => toast.error(errMsg(e, "Couldn't add this person")),
  });
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent wide title="Add a person" description="Contacts are shared with everyone in this workspace.">
        {open && <PersonForm ws={ws} pending={create.isPending} submitLabel="Add person" onSubmit={(b) => create.mutate(b)} />}
      </DialogContent>
    </Dialog>
  );
}

// ------------------------------------------------------------------ CSV import
function ImportDialog({ ws, open, onOpenChange }: { ws: WorkspaceInfo; open: boolean; onOpenChange: (o: boolean) => void }) {
  const qc = useQueryClient();
  const [parsed, setParsed] = React.useState<ReturnType<typeof csvToRows> | null>(null);
  const [fileName, setFileName] = React.useState("");
  const [result, setResult] = React.useState<ImportResult | null>(null);
  React.useEffect(() => { if (!open) { setParsed(null); setResult(null); setFileName(""); } }, [open]);
  const run = useMutation({
    mutationFn: (rows: Record<string, string>[]) => peopleApi.importRows(ws.id, rows),
    onSuccess: (r) => { setResult(r); qc.invalidateQueries({ queryKey: ["workspace", ws.id, "people"] }); if (r.created) toast.success(`Imported ${r.created} ${r.created === 1 ? "person" : "people"}`); },
    onError: (e) => toast.error(errMsg(e, "Import failed")),
  });
  const onFile = async (file: File) => {
    setResult(null);
    setFileName(file.name);
    if (file.size > 2 * 1024 * 1024) { toast.error("CSV files must be under 2 MB."); return; }
    setParsed(csvToRows(parseCsv(await file.text())));
  };
  const tooMany = (parsed?.rows.length ?? 0) > 1000;
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent wide title="Import people from CSV"
        description="The first row must be a header. Recognised columns: name, email, phone, company, title, tags (separated by ;), notes. Up to 1,000 rows.">
        <div className="grid gap-4">
          <Field id="pp-csv" label="CSV file">
            <Input type="file" accept=".csv,text/csv" onChange={(e) => { const f = e.target.files?.[0]; if (f) void onFile(f); }} />
          </Field>
          {parsed && (
            <div className="grid gap-2 text-sm">
              <p className="[overflow-wrap:anywhere]"><span className="font-medium">{fileName}</span>: <span className="tabular-nums">{parsed.rows.length}</span> rows · columns {parsed.columns.join(", ") || "none recognised"}</p>
              {parsed.unknown.length > 0 && <p className="text-[var(--muted)] [overflow-wrap:anywhere]">Ignored columns: {parsed.unknown.join(", ")}</p>}
              {!parsed.columns.includes("full_name") && <p role="alert" className="text-[var(--danger)]">Add a “name” column — every person needs one.</p>}
              {tooMany && <p role="alert" className="text-[var(--danger)]">Split the file: at most 1,000 rows per import.</p>}
              {parsed.rows.length > 0 && (
                <div className="max-h-40 overflow-auto rounded-md border border-[var(--border)]">
                  <table className="w-full text-xs">
                    <thead><tr>{parsed.columns.map((c) => <th key={c} scope="col" className="whitespace-nowrap px-2 py-1 text-left font-medium">{c}</th>)}</tr></thead>
                    <tbody>{parsed.rows.slice(0, 5).map((r, i) => <tr key={i} className="border-t border-[var(--border)]">{parsed.columns.map((c) => <td key={c} className="max-w-48 truncate px-2 py-1" title={r[c]}>{r[c]}</td>)}</tr>)}</tbody>
                  </table>
                </div>
              )}
            </div>
          )}
          {result && (
            <div className="grid gap-2 text-sm" aria-live="polite">
              <p className="flex flex-wrap gap-1 tabular-nums"><Badge tone="success">{result.created} imported</Badge>{result.errors.length > 0 && <><Badge tone="danger">{new Set(result.errors.map((e) => e.row)).size} rows skipped</Badge></>}</p>
              {result.errors.length > 0 && (
                <ul className="max-h-48 overflow-auto rounded-md border border-[var(--border)] p-2 text-xs">
                  {result.errors.map((e, i) => <li key={i} className="[overflow-wrap:anywhere]">CSV line {e.row + 1} · {e.field}: {e.message}</li>)}
                </ul>
              )}
            </div>
          )}
          <DialogFooter>
            <Button variant="secondary" onClick={() => onOpenChange(false)}>{result ? "Done" : "Cancel"}</Button>
            {!result && (
              <Button loading={run.isPending} onClick={() => parsed && run.mutate(parsed.rows)}
                disabled={!parsed || !parsed.rows.length || tooMany || !parsed.columns.includes("full_name")}><Upload /> Import</Button>
            )}
          </DialogFooter>
        </div>
      </DialogContent>
    </Dialog>
  );
}

// ------------------------------------------------------------------ detail
function PersonDetail({ ws, id, onClose }: { ws: WorkspaceInfo; id: string | null; onClose: () => void }) {
  const qc = useQueryClient();
  const canUpdate = usePermission("person.update");
  const canDelete = usePermission("person.delete");
  const [editing, setEditing] = React.useState(false);
  React.useEffect(() => setEditing(false), [id]);
  const q = useQuery({ queryKey: ["workspace", ws.id, "people", "one", id], queryFn: () => peopleApi.get(ws.id, id!), enabled: !!id });
  const p = q.data?.data;
  const save = useMutation({
    mutationFn: (body: PersonInput) => peopleApi.update(ws.id, id!, body, q.data?.etag),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["workspace", ws.id, "people"] }); setEditing(false); toast.success("Saved"); },
    onError: (e) => toast.error(e instanceof ApiError && e.status === 412 ? "Someone else changed this contact. Reopen it to see their changes." : errMsg(e, "Couldn't save")),
  });
  const del = useMutation({
    mutationFn: () => peopleApi.remove(ws.id, id!),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["workspace", ws.id, "people"] }); onClose(); toast.success("Deleted"); },
    onError: (e) => toast.error(errMsg(e, "Couldn't delete")),
  });
  return (
    <Dialog open={!!id} onOpenChange={(o) => !o && onClose()}>
      <DialogContent wide title={p?.full_name ?? "Person"} description={p ? [p.title, p.company].filter(Boolean).join(" · ") || undefined : undefined}>
        {q.isLoading ? <LoadingRows rows={4} /> : q.error || !p ? <ErrorState error={q.error} /> : editing ? (
          <PersonForm ws={ws} initial={p} pending={save.isPending} submitLabel="Save changes" onSubmit={(b) => save.mutate(b)} />
        ) : (
          <div className="grid gap-4">
            <div className="flex min-w-0 items-start gap-3">
              <Avatar name={p.full_name} src={p.avatar_url} size={48} />
              <dl className="grid min-w-0 flex-1 gap-1 text-sm">
                {p.email && <div className="flex min-w-0 items-center gap-2"><Mail className="size-4 shrink-0 text-[var(--muted)]" aria-hidden /><dt className="sr-only">Email</dt><dd className="min-w-0 truncate"><a className="hover:underline" href={`mailto:${p.email}`} title={p.email}>{p.email}</a></dd></div>}
                {p.phone && <div className="flex min-w-0 items-center gap-2"><Phone className="size-4 shrink-0 text-[var(--muted)]" aria-hidden /><dt className="sr-only">Phone</dt><dd className="min-w-0 truncate tabular-nums"><a className="hover:underline" href={`tel:${p.phone}`}>{p.phone}</a></dd></div>}
                {p.linked_user_name && <div className="truncate"><dt className="inline text-[var(--muted)]">Account: </dt><dd className="inline" title={p.linked_user_name}>{p.linked_user_name}</dd></div>}
              </dl>
            </div>
            {p.tags.length > 0 && <div className="flex flex-wrap gap-1">{p.tags.map((t) => <Badge key={t}>{t}</Badge>)}</div>}
            {p.notes && <p className="whitespace-pre-wrap rounded-md bg-[var(--surface-2)] p-3 text-sm [overflow-wrap:anywhere]">{p.notes}</p>}
            <div className="flex flex-wrap justify-between gap-2">
              {canDelete ? <Button variant="ghost" className="text-[var(--danger)]" onClick={() => confirm(`Delete ${p.full_name}?`) && del.mutate()}><Trash2 /> Delete</Button> : <span />}
              {canUpdate && <Button variant="secondary" onClick={() => setEditing(true)}>Edit</Button>}
            </div>
            <LinkedItemsPanel workspace={ws} entity={{ type: "person", id: p.id }} canEdit={canUpdate} />
            <section aria-labelledby="pp-activity" className="grid gap-2">
              <h3 id="pp-activity" className="aay-section-title text-sm font-semibold">Activity</h3>
              <ActivityFeed workspace={ws} scope={{ entity_type: "person", entity_id: p.id }} limit={10} />
            </section>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

// ------------------------------------------------------------------ directory
function PeoplePage({ workspace: ws, searchParams }: ModulePageProps) {
  const router = useRouter();
  const pathname = usePathname();
  const canCreate = usePermission("person.create");
  const [q, setQ] = React.useState("");
  const [debounced, setDebounced] = React.useState("");
  React.useEffect(() => { const t = setTimeout(() => setDebounced(q.trim()), 250); return () => clearTimeout(t); }, [q]);
  const tag = searchParams.get("tag") ?? "";
  const personId = searchParams.get("person");
  const [view, setView] = React.useState<View>("cards");
  React.useEffect(() => { try { if (window.localStorage.getItem(VIEW_KEY) === "table") setView("table"); } catch { /* unavailable */ } }, []);
  const changeView = (v: View) => { setView(v); try { window.localStorage.setItem(VIEW_KEY, v); } catch { /* unavailable */ } };
  const [newOpen, setNewOpen] = React.useState(false);
  const [importOpen, setImportOpen] = React.useState(false);
  const setParam = (key: string, value: string | null) => {
    const next = new URLSearchParams(searchParams.toString());
    if (value) next.set(key, value); else next.delete(key);
    const qs = next.toString();
    router.replace(`${pathname}${qs ? `?${qs}` : ""}`, { scroll: false });
  };
  const tagsQ = useQuery({ queryKey: ["workspace", ws.id, "people", "tags"], queryFn: () => peopleApi.tags(ws.id) });
  const listQ = useInfiniteQuery({
    queryKey: ["workspace", ws.id, "people", "list", { q: debounced, tag }],
    queryFn: ({ pageParam }) => peopleApi.list(ws.id, { q: debounced || undefined, tag: tag || undefined, cursor: pageParam }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.next_cursor ?? undefined,
  });
  const people = listQ.data?.pages.flatMap((p) => p.items) ?? [];
  const filtered = !!debounced || !!tag;
  return (
    <>
      <PageHeader title="People" icon="users" description="Contacts your team works with."
        actions={<>
          {canCreate && <Button variant="secondary" onClick={() => setImportOpen(true)}><Upload /> Import CSV</Button>}
          {canCreate && <Button onClick={() => setNewOpen(true)}><Plus /> Add person</Button>}
        </>} />
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <div className="relative min-w-0 flex-[1_1_12rem]">
          <label htmlFor="pp-search" className="sr-only">Search people</label>
          <Search className="pointer-events-none absolute left-2 top-2.5 size-4 text-[var(--muted)]" aria-hidden />
          <Input id="pp-search" className="pl-8" placeholder="Search by name, email or company" value={q} onChange={(e) => setQ(e.target.value)} />
        </div>
        <label htmlFor="pp-tag" className="sr-only">Filter by tag</label>
        <NativeSelect id="pp-tag" className="w-40 shrink-0" value={tag} onChange={(e) => setParam("tag", e.target.value || null)}>
          <option value="">All tags</option>
          {(tagsQ.data ?? []).map((t) => <option key={t.tag} value={t.tag}>{t.tag} ({t.count})</option>)}
        </NativeSelect>
        <div className="flex shrink-0 rounded-md border border-[var(--border)]" role="group" aria-label="View">
          <Button variant="ghost" size="icon-sm" aria-label="Card view" aria-pressed={view === "cards"} onClick={() => changeView("cards")} className={cn(view === "cards" && "bg-[var(--surface-2)]")}><LayoutGrid /></Button>
          <Button variant="ghost" size="icon-sm" aria-label="Table view" aria-pressed={view === "table"} onClick={() => changeView("table")} className={cn(view === "table" && "bg-[var(--surface-2)]")}><List /></Button>
        </div>
      </div>
      {listQ.isLoading ? <LoadingRows rows={6} /> : listQ.error ? <ErrorState error={listQ.error} retry={listQ.refetch} /> : people.length === 0 ? (
        filtered ? <KiriEmpty title="Nobody matches" description="Try a different search or tag." icon="search" /> : (
          <KiriEmpty title="No contacts yet" icon="users"
            description={canCreate ? "Add the people you work with, or import them from a CSV export." : "Contacts appear here once someone adds them."}
            action={canCreate ? <Button onClick={() => setNewOpen(true)}><Plus /> Add a person</Button> : undefined} />
        )
      ) : view === "cards" ? (
        <ul className="grid auto-rows-fr gap-3 sm:grid-cols-2 xl:grid-cols-3">
          {people.map((p) => (
            <li key={p.id} className="min-w-0">
              <Card interactive className="relative flex h-full items-start gap-3 p-4">
                <Avatar name={p.full_name} src={p.avatar_url} size={40} />
                <div className="min-w-0 flex-1">
                  <button type="button" title={p.full_name} className="block w-full truncate text-left font-medium after:absolute after:inset-0 hover:underline" onClick={() => setParam("person", p.id)}>{p.full_name}</button>
                  <p className="truncate text-sm text-[var(--muted)]" title={[p.title, p.company].filter(Boolean).join(" · ") || p.email || undefined}>{[p.title, p.company].filter(Boolean).join(" · ") || p.email || "—"}</p>
                  {p.tags.length > 0 && <div className="mt-2 flex min-w-0 flex-wrap gap-1">{p.tags.slice(0, 4).map((t) => <Badge key={t}>{t}</Badge>)}</div>}
                </div>
              </Card>
            </li>
          ))}
        </ul>
      ) : (
        <Card className="overflow-x-auto">
          <table className="w-full table-fixed text-sm">
            <thead className="text-left text-xs text-[var(--muted)]">
              <tr className="border-b border-[var(--border)]">
                <th scope="col" className="px-3 py-2 font-medium">Name</th>
                <th scope="col" className="hidden w-[30%] px-3 py-2 font-medium sm:table-cell">Email</th>
                <th scope="col" className="hidden w-[20%] px-3 py-2 font-medium md:table-cell">Company</th>
                <th scope="col" className="hidden w-[22%] px-3 py-2 font-medium lg:table-cell">Tags</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--border)]">
              {people.map((p) => (
                <tr key={p.id} className="hover:bg-[var(--surface-2)]">
                  <td className="px-3 py-2"><button type="button" title={p.full_name} className="flex w-full min-w-0 items-center gap-2 text-left hover:underline" onClick={() => setParam("person", p.id)}><Avatar name={p.full_name} src={p.avatar_url} size={24} /><span className="min-w-0 truncate">{p.full_name}</span></button></td>
                  <td className="hidden truncate px-3 py-2 text-[var(--muted)] sm:table-cell" title={p.email ?? undefined}>{p.email ?? "—"}</td>
                  <td className="hidden truncate px-3 py-2 text-[var(--muted)] md:table-cell" title={p.company || undefined}>{p.company || "—"}</td>
                  <td className="hidden px-3 py-2 lg:table-cell"><span className="flex min-w-0 flex-wrap gap-1">{p.tags.map((t) => <Badge key={t}>{t}</Badge>)}</span></td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      )}
      {listQ.hasNextPage && <div className="mt-3 text-center"><Button variant="ghost" size="sm" loading={listQ.isFetchingNextPage} onClick={() => listQ.fetchNextPage()}>Load more</Button></div>}
      <NewPersonDialog ws={ws} open={newOpen} onOpenChange={setNewOpen} />
      <ImportDialog ws={ws} open={importOpen} onOpenChange={setImportOpen} />
      <PersonDetail ws={ws} id={personId} onClose={() => setParam("person", null)} />
    </>
  );
}

function RecentPeople({ workspace: ws, size }: WidgetProps) {
  const limit = Math.max(3, Math.min(12, size.h * 2));
  const { data, isLoading, error, refetch } = useQuery({ queryKey: ["workspace", ws.id, "people", "recent", limit], queryFn: () => peopleApi.recent(ws.id, limit) });
  if (isLoading) return <LoadingRows rows={3} />;
  if (error) return <ErrorState error={error} retry={refetch} />;
  if (!data?.length) return <p className="text-sm text-[var(--muted)]">No contacts yet. <Link className="underline" href={`/w/${ws.slug}/people`}>Add one</Link></p>;
  return (
    <ul className="grid gap-2">
      {data.map((p) => (
        <li key={p.id} className="flex min-w-0 items-center gap-2 text-sm">
          <Avatar name={p.full_name} src={p.avatar_url} size={24} />
          <Link href={`/w/${ws.slug}/people?person=${p.id}`} title={p.full_name} className="min-w-0 flex-1 truncate hover:underline">{p.full_name}</Link>
          <span className="min-w-0 max-w-[45%] truncate text-xs text-[var(--muted)]" title={p.company || undefined}>{p.company}</span>
        </li>
      ))}
    </ul>
  );
}

export default defineModule({
  key: "people",
  pages: { people: PeoplePage },
  widgets: { "people.recent": RecentPeople },
});
