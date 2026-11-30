"use client";
import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Archive, ArchiveRestore, ArrowLeft, Mail, Pencil, Phone, Plus, Search, Trash2, UserPlus, X } from "lucide-react";
import {
  Badge, Button, Card, CardContent, CardHeader, CardTitle, Dialog, DialogContent, DialogFooter, Field, Input, Switch,
} from "@aayama/ui";
import {
  ActivityFeed, ApiError, ErrorState, LinkedItemsPanel, LoadingRows, PageHeader, KiriEmpty, formatMoney, toast,
  usePermissions, type ModulePageProps, type WorkspaceInfo,
} from "@aayama/sdk";
import { clientKeys, clientsApi, type Client, type ContactInput } from "./api";
import { ClientFormDialog } from "./form";

function useDebounced<T>(value: T, ms = 250): T {
  const [v, setV] = React.useState(value);
  React.useEffect(() => { const t = setTimeout(() => setV(value), ms); return () => clearTimeout(t); }, [value, ms]);
  return v;
}

function useCaps(ws: WorkspaceInfo) {
  const { data, isLoading } = usePermissions(ws.id);
  const has = (c: string) => !!data?.capabilities.includes(c);
  return { loading: isLoading, read: has("client.read"), create: has("client.create"), update: has("client.update"), remove: has("client.delete") };
}

function ClientRow({ ws, c }: { ws: WorkspaceInfo; c: Client }) {
  return (
    <li className="relative flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-3 transition-colors hover:bg-[var(--surface-2)] sm:flex-nowrap">
      <div className="min-w-0 flex-[1_1_12rem]">
        <Link href={`/w/${ws.slug}/clients?client=${c.id}`} title={c.name} className="block truncate font-medium after:absolute after:inset-0 hover:underline focus-visible:underline">{c.name}</Link>
        <p className="truncate text-sm text-[var(--muted)]" title={[c.company, c.email].filter(Boolean).join(" · ") || undefined}>{[c.company, c.email].filter(Boolean).join(" · ") || "No contact details yet"}</p>
      </div>
      {c.archived_at && <Badge className="shrink-0">Archived</Badge>}
      <span className="shrink-0 whitespace-nowrap text-xs tabular-nums text-[var(--muted)]">{c.currency} · net {c.payment_terms_days}</span>
      {c.default_rate_minor != null && <span className="shrink-0 whitespace-nowrap text-sm tabular-nums">{formatMoney(c.default_rate_minor, c.currency)}/h</span>}
    </li>
  );
}

export function ClientList({ workspace: ws }: ModulePageProps) {
  const router = useRouter();
  const caps = useCaps(ws);
  const [q, setQ] = React.useState("");
  const [archived, setArchived] = React.useState(false);
  const [open, setOpen] = React.useState(false);
  const dq = useDebounced(q.trim());
  const query = useInfiniteQuery({
    queryKey: clientKeys.list(ws.id, { q: dq, archived }),
    queryFn: ({ pageParam }) => clientsApi.list(ws.id, dq || undefined, archived, pageParam),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.next_cursor ?? undefined,
    enabled: caps.read,
  });
  const items = query.data?.pages.flatMap((p) => p.items) ?? [];
  const filtered = !!dq || archived;

  let body: React.ReactNode;
  if (caps.loading || (caps.read && query.isLoading)) body = <LoadingRows rows={5} />;
  else if (!caps.read) body = <KiriEmpty title="You don't have access to clients" description="Ask a workspace manager for access." icon="users" />;
  else if (query.error) body = <ErrorState error={query.error} retry={query.refetch} />;
  else if (items.length === 0 && !filtered) {
    body = <KiriEmpty title="No clients yet" icon="users"
      description={caps.create ? "Add the people and companies you work for. Invoices pick up their currency and payment terms." : "Clients will appear here once someone adds them."}
      action={caps.create ? <Button onClick={() => setOpen(true)}><Plus /> Add a client</Button> : undefined} />;
  } else if (items.length === 0) {
    body = <p className="rounded-[var(--radius-lg)] border border-dashed border-[var(--border)] p-6 text-center text-sm text-[var(--muted)]">No clients match “{dq}”.</p>;
  } else {
    body = (
      <Card>
        <ul className="divide-y divide-[var(--border)]">{items.map((c) => <ClientRow key={c.id} ws={ws} c={c} />)}</ul>
        {query.hasNextPage && (
          <div className="border-t border-[var(--border)] p-3 text-center">
            <Button variant="ghost" size="sm" onClick={() => query.fetchNextPage()} loading={query.isFetchingNextPage}>Load more</Button>
          </div>
        )}
      </Card>
    );
  }

  return (
    <>
      <PageHeader title="Clients" icon="users" description="The people and companies you bill."
        actions={caps.create ? <Button onClick={() => setOpen(true)}><Plus /> New client</Button> : undefined} />
      {caps.read && (
        <div className="mb-4 flex flex-wrap items-center gap-3">
          <div className="relative min-w-0 flex-[1_1_14rem]">
            <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-[var(--muted)]" aria-hidden />
            <label htmlFor="client-search" className="sr-only">Search clients</label>
            <Input id="client-search" type="search" className="pl-9" placeholder="Search by name, company or email" value={q} onChange={(e) => setQ(e.target.value)} />
          </div>
          <label htmlFor="client-archived" className="flex shrink-0 items-center gap-2 whitespace-nowrap text-sm">
            <Switch id="client-archived" checked={archived} onCheckedChange={setArchived} /> Show archived
          </label>
        </div>
      )}
      {body}
      <ClientFormDialog ws={ws} open={open} onOpenChange={setOpen} onSaved={(c) => router.push(`/w/${ws.slug}/clients?client=${c.id}`)} />
    </>
  );
}

function ContactDialog({ open, onOpenChange, onSubmit, pending }: {
  open: boolean; onOpenChange: (o: boolean) => void; onSubmit: (c: ContactInput) => void; pending: boolean;
}) {
  const [c, setC] = React.useState<ContactInput>({ name: "", email: "", phone: "", role: "" });
  React.useEffect(() => { if (open) setC({ name: "", email: "", phone: "", role: "" }); }, [open]);
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent title="Add contact" description="Someone at this client you deal with.">
        <form className="grid gap-3" onSubmit={(e) => { e.preventDefault(); if (c.name.trim()) onSubmit({ ...c, name: c.name.trim() }); }}>
          <Field id="ct-name" label="Name"><Input autoFocus required maxLength={200} value={c.name} onChange={(e) => setC({ ...c, name: e.target.value })} /></Field>
          <Field id="ct-role" label="Role"><Input maxLength={100} value={c.role} onChange={(e) => setC({ ...c, role: e.target.value })} placeholder="Accounts payable" /></Field>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field id="ct-email" label="Email"><Input type="email" maxLength={320} value={c.email} onChange={(e) => setC({ ...c, email: e.target.value })} /></Field>
            <Field id="ct-phone" label="Phone"><Input type="tel" maxLength={50} value={c.phone} onChange={(e) => setC({ ...c, phone: e.target.value })} /></Field>
          </div>
          <DialogFooter><Button type="submit" loading={pending} disabled={!c.name.trim()}>Add contact</Button></DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function ClientDetailView({ workspace: ws, clientId }: { workspace: WorkspaceInfo; clientId: string }) {
  const router = useRouter();
  const qc = useQueryClient();
  const caps = useCaps(ws);
  const key = clientKeys.detail(ws.id, clientId);
  const { data: res, isLoading, error, refetch } = useQuery({ queryKey: key, queryFn: () => clientsApi.get(ws.id, clientId) });
  const [editing, setEditing] = React.useState(false);
  const [adding, setAdding] = React.useState(false);
  const [confirmDelete, setConfirmDelete] = React.useState(false);
  const client = res?.data;
  React.useEffect(() => { if (client) document.title = `${client.name} · Clients · ${ws.name}`; }, [client, ws.name]);
  const refresh = () => qc.invalidateQueries({ queryKey: clientKeys.all(ws.id) });
  const fail = (fallback: string) => (e: unknown) => toast.error(e instanceof ApiError ? e.message : fallback);

  const archive = useMutation({
    mutationFn: (archived: boolean) => clientsApi.update(ws.id, clientId, { archived }, res?.etag),
    onSuccess: (_r, archived) => { refresh(); toast.success(archived ? "Client archived" : "Client restored"); },
    onError: fail("Couldn't update the client"),
  });
  const del = useMutation({
    mutationFn: () => clientsApi.remove(ws.id, clientId),
    onSuccess: () => { refresh(); toast.success("Client deleted"); router.push(`/w/${ws.slug}/clients`); },
    onError: fail("Couldn't delete the client"),
  });
  const addContact = useMutation({
    mutationFn: (c: ContactInput) => clientsApi.addContact(ws.id, clientId, c),
    onSuccess: () => { refresh(); setAdding(false); },
    onError: fail("Couldn't add the contact"),
  });
  const removeContact = useMutation({
    mutationFn: (cid: string) => clientsApi.removeContact(ws.id, clientId, cid),
    onSuccess: refresh,
    onError: fail("Couldn't remove the contact"),
  });

  const back = <nav aria-label="Breadcrumb" className="mb-2 text-sm text-[var(--muted)]"><Link href={`/w/${ws.slug}/clients`} className="inline-flex items-center gap-1 hover:underline"><ArrowLeft className="size-3" /> Clients</Link></nav>;
  if (isLoading || caps.loading) return <LoadingRows rows={6} />;
  if (!caps.read) return <>{back}<KiriEmpty title="You don't have access to clients" icon="users" /></>;
  if (error || !client) return <>{back}<ErrorState error={error} retry={refetch} /></>;

  return (
    <>
      {back}
      <PageHeader title={client.name} description={client.company || undefined}
        actions={<>
          {client.archived_at && <Badge>Archived</Badge>}
          {caps.update && <Button variant="secondary" onClick={() => setEditing(true)}><Pencil /> Edit</Button>}
          {caps.update && (
            <Button variant="ghost" onClick={() => archive.mutate(!client.archived_at)} loading={archive.isPending}>
              {client.archived_at ? <><ArchiveRestore /> Restore</> : <><Archive /> Archive</>}
            </Button>
          )}
          {caps.remove && <Button variant="ghost" className="text-[var(--danger)]" onClick={() => setConfirmDelete(true)}><Trash2 /> Delete</Button>}
        </>} />
      <div className="grid items-start gap-4 lg:grid-cols-3">
        <div className="grid min-w-0 content-start gap-4 lg:col-span-2">
          <Card>
            <CardHeader><CardTitle>Billing</CardTitle></CardHeader>
            <CardContent>
              <dl className="grid gap-x-6 gap-y-3 text-sm sm:grid-cols-2">
                <div className="min-w-0"><dt className="text-[var(--muted)]">Email</dt><dd className="truncate">{client.email ? <a className="hover:underline" href={`mailto:${client.email}`} title={client.email}>{client.email}</a> : "—"}</dd></div>
                <div className="min-w-0"><dt className="text-[var(--muted)]">Phone</dt><dd className="truncate tabular-nums">{client.phone || "—"}</dd></div>
                <div><dt className="text-[var(--muted)]">Currency</dt><dd>{client.currency}</dd></div>
                <div><dt className="text-[var(--muted)]">Payment terms</dt><dd>{client.payment_terms_days === 0 ? "Due on receipt" : `Net ${client.payment_terms_days} days`}</dd></div>
                <div><dt className="text-[var(--muted)]">Default rate</dt><dd className="tabular-nums">{client.default_rate_minor != null ? `${formatMoney(client.default_rate_minor, client.currency)} / hour` : "—"}</dd></div>
                <div className="min-w-0"><dt className="text-[var(--muted)]">Tax ID</dt><dd className="truncate" title={client.tax_id || undefined}>{client.tax_id || "—"}</dd></div>
                <div className="min-w-0 sm:col-span-2"><dt className="text-[var(--muted)]">Billing address</dt><dd className="whitespace-pre-line [overflow-wrap:anywhere]">{client.billing_address || "—"}</dd></div>
              </dl>
            </CardContent>
          </Card>
          <Card>
            <CardHeader className="flex flex-row items-center justify-between">
              <CardTitle>Contacts</CardTitle>
              {caps.update && <Button size="sm" variant="secondary" className="shrink-0" onClick={() => setAdding(true)}><UserPlus /> Add contact</Button>}
            </CardHeader>
            <CardContent>
              {client.contacts.length === 0 ? <p className="text-sm text-[var(--muted)]">No contacts yet.</p> : (
                <ul className="divide-y divide-[var(--border)]">
                  {client.contacts.map((c) => (
                    <li key={c.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2 text-sm">
                      <div className="min-w-0 flex-[1_1_10rem]"><p className="truncate font-medium" title={c.name}>{c.name}</p>{c.role && <p className="truncate text-xs text-[var(--muted)]" title={c.role}>{c.role}</p>}</div>
                      {c.email && <a className="inline-flex min-w-0 max-w-full items-center gap-1 text-[var(--muted)] hover:underline" href={`mailto:${c.email}`} title={c.email}><Mail className="size-3 shrink-0" aria-hidden /><span className="min-w-0 truncate">{c.email}</span></a>}
                      {c.phone && <span className="inline-flex shrink-0 items-center gap-1 tabular-nums text-[var(--muted)]"><Phone className="size-3 shrink-0" aria-hidden />{c.phone}</span>}
                      {caps.update && <Button className="shrink-0" variant="ghost" size="icon-sm" aria-label={`Remove ${c.name}`} onClick={() => removeContact.mutate(c.id)}><X /></Button>}
                    </li>
                  ))}
                </ul>
              )}
            </CardContent>
          </Card>
          <Card>
            <CardHeader><CardTitle>Notes</CardTitle></CardHeader>
            <CardContent><p className="whitespace-pre-line text-sm [overflow-wrap:anywhere]">{client.notes || <span className="text-[var(--muted)]">No notes.</span>}</p></CardContent>
          </Card>
          <Card><CardContent className="pt-4"><LinkedItemsPanel workspace={ws} entity={{ type: "client", id: client.id }} canEdit={caps.update} /></CardContent></Card>
        </div>
        <Card className="min-w-0 content-start">
          <CardHeader><CardTitle>Activity</CardTitle></CardHeader>
          <CardContent><ActivityFeed workspace={ws} scope={{ entity_type: "client", entity_id: client.id }} /></CardContent>
        </Card>
      </div>
      <ClientFormDialog ws={ws} client={client} etag={res?.etag} open={editing} onOpenChange={setEditing} />
      <ContactDialog open={adding} onOpenChange={setAdding} onSubmit={(c) => addContact.mutate(c)} pending={addContact.isPending} />
      <Dialog open={confirmDelete} onOpenChange={setConfirmDelete}>
        <DialogContent title={`Delete ${client.name}?`} description="This removes the client and its contacts. Existing invoices keep their copy of the client's id. Archive instead if you may need it again.">
          <DialogFooter>
            <Button variant="secondary" onClick={() => setConfirmDelete(false)}>Cancel</Button>
            <Button variant="danger" onClick={() => del.mutate()} loading={del.isPending}><Trash2 /> Delete client</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
