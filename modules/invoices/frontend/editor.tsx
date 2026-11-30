"use client";
import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowDown, ArrowLeft, ArrowUp, Plus, Trash2 } from "lucide-react";
import { Button, Card, CardContent, CardHeader, CardTitle, Field, Input, NativeSelect, Textarea } from "@aayama/ui";
import {
  ApiError, ErrorState, LoadingRows, PageHeader, KiriEmpty, api, formatMoney, newIdempotencyKey, parseMoney, toast,
  type Project, type WorkspaceInfo,
} from "@aayama/sdk";
import {
  addDays, invoiceKeys, invoicesApi, lineTax, lineTotal, minorToInput, parseQuantity, todayIso,
  type InvoiceDetail, type InvoiceInput,
} from "./api";
import { useInvoiceCaps } from "./list";

interface Row { key: string; description: string; quantity: string; price: string; tax: string }

let rowSeq = 0;
const newRow = (): Row => ({ key: `r${++rowSeq}`, description: "", quantity: "1", price: "", tax: "0" });

function bpToInput(bp: number) {
  return (bp / 100).toString();
}

export function InvoiceEditor({ ws, invoiceRef }: { ws: WorkspaceInfo; invoiceRef?: string }) {
  const caps = useInvoiceCaps(ws);
  const existing = useQuery({
    queryKey: invoiceKeys.detail(ws.id, invoiceRef ?? ""), queryFn: () => invoicesApi.get(ws.id, invoiceRef!),
    enabled: !!invoiceRef,
  });
  const clients = useQuery({ queryKey: invoiceKeys.clients(ws.id), queryFn: () => invoicesApi.clientOptions(ws.id), enabled: caps.create || caps.update });
  const projects = useQuery({
    queryKey: ["workspace", ws.id, "projects", { status: "" }],
    queryFn: () => api.get<Project[]>(`/workspaces/${ws.id}/projects`),
    enabled: ws.modules.includes("projects"), retry: false,
  });

  const back = <nav aria-label="Breadcrumb" className="mb-2 text-sm text-[var(--muted)]"><Link href={`/w/${ws.slug}/invoices${invoiceRef ? `/${invoiceRef}` : ""}`} className="inline-flex items-center gap-1 hover:underline"><ArrowLeft className="size-3" /> {invoiceRef ?? "Invoices"}</Link></nav>;
  if (caps.loading || existing.isLoading || clients.isLoading) return <LoadingRows rows={8} />;
  if (invoiceRef ? !caps.update : !caps.create) return <>{back}<KiriEmpty title="You can't edit invoices here" description="Ask a workspace manager for editor access." icon="receipt" /></>;
  if (existing.error) return <>{back}<ErrorState error={existing.error} retry={existing.refetch} /></>;
  if (clients.error) return <>{back}<ErrorState error={clients.error} retry={clients.refetch} /></>;
  const inv = existing.data?.data;
  if (inv && inv.status !== "draft") {
    return <>{back}<KiriEmpty title="Only drafts can be edited" description={`${inv.number} has been ${inv.status}. Void it and create a new invoice to change it.`} icon="receipt" /></>;
  }
  if (!clients.data?.length) {
    return <>{back}<KiriEmpty title="Add a client first" description="Every invoice is addressed to a client." icon="users"
      action={<Button asChild><Link href={`/w/${ws.slug}/clients`}>Go to Clients</Link></Button>} /></>;
  }
  return <>{back}<EditorForm ws={ws} invoice={inv} etag={existing.data?.etag ?? null} clients={clients.data} projects={projects.data ?? []} /></>;
}

function EditorForm({ ws, invoice, etag, clients, projects }: {
  ws: WorkspaceInfo; invoice?: InvoiceDetail; etag: string | null;
  clients: { id: string; name: string; currency: string; payment_terms_days: number }[]; projects: Project[];
}) {
  const router = useRouter();
  const qc = useQueryClient();
  const [idem] = React.useState(newIdempotencyKey);
  const [clientId, setClientId] = React.useState(invoice?.client_id ?? "");
  const [projectId, setProjectId] = React.useState(invoice?.project_id ?? "");
  const [issue, setIssue] = React.useState(invoice?.issue_date ?? todayIso());
  const [due, setDue] = React.useState(invoice?.due_date ?? "");
  const [dueTouched, setDueTouched] = React.useState(!!invoice);
  const [currency, setCurrency] = React.useState(invoice?.currency ?? "");
  const [notes, setNotes] = React.useState(invoice?.notes ?? "");
  const [rows, setRows] = React.useState<Row[]>(() => invoice?.items.length
    ? invoice.items.map((i) => ({ key: `r${++rowSeq}`, description: i.description, quantity: String(Number(i.quantity)), price: minorToInput(i.unit_price_minor, invoice.currency), tax: bpToInput(i.tax_rate_bp) }))
    : [newRow()]);
  const client = clients.find((c) => c.id === clientId);
  const cur = (currency || client?.currency || "INR").toUpperCase();

  React.useEffect(() => {
    if (client && !dueTouched && issue) setDue(addDays(issue, client.payment_terms_days));
  }, [client, issue, dueTouched]);
  React.useEffect(() => { if (client && !invoice) setCurrency(client.currency); }, [client, invoice]);

  const parsed = rows.map((r) => {
    const qty = parseQuantity(r.quantity);
    const price = r.price.trim() ? parseMoney(r.price, cur) : null;
    const bp = r.tax.trim() ? parseMoney(r.tax, "USD") : 0;   // "18" → 1800 basis points
    const errors = {
      description: r.description.trim() ? undefined : "Describe the work",
      quantity: qty === null ? "Up to 3 decimals, more than 0" : undefined,
      price: price === null || price < 0 ? "Enter an amount" : undefined,
      tax: bp === null || bp < 0 || bp > 10000 ? "0–100%" : undefined,
    };
    const lt = qty !== null && price !== null && price >= 0 ? lineTotal(qty, price) : 0;
    const tax = bp !== null && bp >= 0 ? lineTax(lt, bp) : 0;
    return { qty, price, bp, errors, lt, tax };
  });
  const subtotal = parsed.reduce((s, p) => s + p.lt, 0);
  const taxTotal = parsed.reduce((s, p) => s + p.tax, 0);
  const rowsInvalid = parsed.some((p) => Object.values(p.errors).some(Boolean));
  const dueError = due && issue && due < issue ? "Due date can't be before the issue date" : undefined;
  const invalid = !clientId || !issue || !due || !!dueError || rowsInvalid || !/^[A-Z]{3}$/.test(cur);

  const save = useMutation({
    mutationFn: async () => {
      const body: InvoiceInput = {
        client_id: clientId, project_id: projectId || null, issue_date: issue, due_date: due, currency: cur, notes,
        items: rows.map((r, i) => ({ description: r.description.trim(), quantity: r.quantity.trim(), unit_price_minor: parsed[i]!.price!, tax_rate_bp: parsed[i]!.bp! })),
      };
      if (invoice) return (await invoicesApi.update(ws.id, invoice.number, body, etag)).data;
      return invoicesApi.create(ws.id, body, idem);
    },
    onSuccess: (inv) => {
      qc.invalidateQueries({ queryKey: invoiceKeys.all(ws.id) });
      toast.success(invoice ? "Invoice saved" : `Created ${inv.number}`);
      router.push(`/w/${ws.slug}/invoices/${inv.number}`);
    },
    onError: (e) => toast.error(e instanceof ApiError && e.status === 412
      ? "Someone else changed this invoice. Reload to see their changes."
      : e instanceof ApiError ? e.message : "Couldn't save the invoice"),
  });

  const update = (i: number, patch: Partial<Row>) => setRows(rows.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  const move = (i: number, d: -1 | 1) => {
    const next = [...rows];
    const [r] = next.splice(i, 1);
    next.splice(i + d, 0, r!);
    setRows(next);
  };

  return (
    <form onSubmit={(e) => { e.preventDefault(); if (!invalid) save.mutate(); }}>
      <PageHeader title={invoice ? `Edit ${invoice.number}` : "New invoice"} icon="receipt"
        description={invoice ? "Drafts can be changed until they're sent." : "The number is assigned when you save."}
        actions={<Button type="submit" loading={save.isPending} disabled={invalid}>{invoice ? "Save draft" : "Create draft"}</Button>} />
      <div className="grid gap-4">
        <Card>
          <CardContent className="grid gap-3 pt-4 sm:grid-cols-2 lg:grid-cols-5">
            <Field id="inv-client" label="Client">
              <NativeSelect required value={clientId} onChange={(e) => setClientId(e.target.value)}>
                <option value="">Choose a client…</option>
                {clients.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
              </NativeSelect>
            </Field>
            <Field id="inv-project" label="Project (optional)">
              <NativeSelect value={projectId} onChange={(e) => setProjectId(e.target.value)}>
                <option value="">No project</option>
                {projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
              </NativeSelect>
            </Field>
            <Field id="inv-issue" label="Issue date"><Input type="date" required value={issue} onChange={(e) => setIssue(e.target.value)} /></Field>
            <Field id="inv-due" label="Due date" error={dueError} hint={client && !dueTouched ? `Net ${client.payment_terms_days}` : undefined}>
              <Input type="date" required value={due} onChange={(e) => { setDue(e.target.value); setDueTouched(true); }} />
            </Field>
            <Field id="inv-cur" label="Currency"><Input maxLength={3} className="uppercase" value={cur} onChange={(e) => setCurrency(e.target.value.toUpperCase())} /></Field>
          </CardContent>
        </Card>
        <Card>
          <CardHeader><CardTitle>Line items</CardTitle></CardHeader>
          <CardContent className="grid gap-3">
            <div className="hidden grid-cols-[minmax(0,1fr)_6rem_8rem_5rem_8rem_6.5rem] gap-2 text-xs font-medium text-[var(--muted)] md:grid" aria-hidden>
              <span>Description</span><span>Qty</span><span>Unit price</span><span>Tax %</span><span className="text-right">Amount</span><span />
            </div>
            <ol className="grid gap-3">
              {rows.map((r, i) => {
                const p = parsed[i]!;
                const n = i + 1;
                return (
                  <li key={r.key} className="grid grid-cols-2 gap-2 [&>div]:min-w-0 rounded-[var(--radius-md)] border border-[var(--border)] p-2 md:grid-cols-[minmax(0,1fr)_6rem_8rem_5rem_8rem_6.5rem] md:items-start md:border-0 md:p-0">
                    <div className="col-span-2 md:col-span-1">
                      <label htmlFor={`${r.key}-d`} className="sr-only">Line {n} description</label>
                      <Input id={`${r.key}-d`} value={r.description} maxLength={1000} placeholder="What you did" aria-invalid={!!p.errors.description && !!r.description}
                        onChange={(e) => update(i, { description: e.target.value })} />
                    </div>
                    <div>
                      <label htmlFor={`${r.key}-q`} className="text-xs text-[var(--muted)] md:sr-only">Quantity</label>
                      <Input id={`${r.key}-q`} inputMode="decimal" value={r.quantity} aria-invalid={!!p.errors.quantity} onChange={(e) => update(i, { quantity: e.target.value })} />
                    </div>
                    <div>
                      <label htmlFor={`${r.key}-p`} className="text-xs text-[var(--muted)] md:sr-only">Unit price ({cur})</label>
                      <Input id={`${r.key}-p`} inputMode="decimal" placeholder="0.00" value={r.price} aria-invalid={!!p.errors.price && !!r.price} onChange={(e) => update(i, { price: e.target.value })} />
                    </div>
                    <div>
                      <label htmlFor={`${r.key}-t`} className="text-xs text-[var(--muted)] md:sr-only">Tax %</label>
                      <Input id={`${r.key}-t`} inputMode="decimal" value={r.tax} aria-invalid={!!p.errors.tax} onChange={(e) => update(i, { tax: e.target.value })} />
                    </div>
                    <p className="min-w-0 self-center truncate text-right text-sm tabular-nums" title={formatMoney(p.lt, cur)} aria-label={`Line ${n} amount`}>{formatMoney(p.lt, cur)}</p>
                    <div className="flex justify-end gap-1">
                      <Button type="button" variant="ghost" size="icon-sm" aria-label={`Move line ${n} up`} disabled={i === 0} onClick={() => move(i, -1)}><ArrowUp /></Button>
                      <Button type="button" variant="ghost" size="icon-sm" aria-label={`Move line ${n} down`} disabled={i === rows.length - 1} onClick={() => move(i, 1)}><ArrowDown /></Button>
                      <Button type="button" variant="ghost" size="icon-sm" aria-label={`Remove line ${n}`} disabled={rows.length === 1} onClick={() => setRows(rows.filter((_, j) => j !== i))}><Trash2 /></Button>
                    </div>
                  </li>
                );
              })}
            </ol>
            <div><Button type="button" variant="secondary" size="sm" onClick={() => setRows([...rows, newRow()])}><Plus /> Add line</Button></div>
            <dl className="ml-auto grid w-full max-w-xs grid-cols-[1fr_auto] gap-x-4 gap-y-1 text-sm" aria-live="polite">
              <dt className="text-[var(--muted)]">Subtotal</dt><dd className="text-right tabular-nums">{formatMoney(subtotal, cur)}</dd>
              <dt className="text-[var(--muted)]">Tax</dt><dd className="text-right tabular-nums">{formatMoney(taxTotal, cur)}</dd>
              <dt className="font-semibold">Total</dt><dd className="text-right font-semibold tabular-nums">{formatMoney(subtotal + taxTotal, cur)}</dd>
            </dl>
            <p className="text-xs text-[var(--muted)]">Amounts are rounded half-up per line; the server recalculates totals when you save.</p>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="pt-4">
            <Field id="inv-notes" label="Notes"><Textarea rows={3} maxLength={10000} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Payment instructions, thanks, …" /></Field>
          </CardContent>
        </Card>
      </div>
    </form>
  );
}
