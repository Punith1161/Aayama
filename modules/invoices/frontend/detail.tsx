"use client";
import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, Ban, CheckCircle2, Pencil, Printer, Send, Trash2 } from "lucide-react";
import { Badge, Button, Card, CardContent, CardHeader, CardTitle, Dialog, DialogContent, DialogFooter, Field, Input, DateInput } from "@aayama/ui";
import {
  ActivityFeed, ApiError, ErrorState, LinkedItemsPanel, LoadingRows, KiriEmpty, formatMoney, toast, type WorkspaceInfo,
} from "@aayama/sdk";
import { STATUS_LABEL, STATUS_TONE, formatDate, invoiceKeys, invoicesApi, todayIso, type InvoiceDetail } from "./api";
import { useInvoiceCaps } from "./list";

type Action = "send" | "paid" | "void" | "delete";

const CONFIRM: Record<Action, { title: string; body: string; cta: string }> = {
  send: { title: "Send this invoice?", body: "It will be marked as sent and can no longer be edited. Send the PDF or print to your client yourself.", cta: "Mark as sent" },
  paid: { title: "Mark as paid?", body: "Record the date the payment arrived. This can't be undone.", cta: "Mark paid" },
  void: { title: "Void this invoice?", body: "A voided invoice keeps its number but is no longer owed. This can't be undone.", cta: "Void invoice" },
  delete: { title: "Delete this draft?", body: "The draft is removed. Its number won't be reused.", cta: "Delete draft" },
};

/* Print: only the invoice sheet is printed — app chrome is hidden without touching the shell. */
const PRINT_CSS = `@media print {
  body * { visibility: hidden !important; }
  #invoice-sheet, #invoice-sheet * { visibility: visible !important; }
  #invoice-sheet { position: absolute; inset: 0 auto auto 0; width: 100%; margin: 0; }
  @page { margin: 16mm; }
}`;

function Sheet({ inv }: { inv: InvoiceDetail }) {
  return (
    <article id="invoice-sheet" aria-label={`Invoice ${inv.number}`}
      className="rounded-[var(--radius-lg)] border border-[var(--border)] bg-[var(--surface)] p-6 sm:p-10 print:rounded-none print:border-0 print:bg-white print:p-0 print:text-black">
      <header className="flex flex-wrap items-start justify-between gap-4 border-b border-[var(--border)] pb-6 print:border-black/20">
        <div className="min-w-0">
          <p className="text-xs uppercase tracking-wide text-[var(--muted)] print:text-black/60">Invoice</p>
          <h2 className="text-2xl font-semibold tabular-nums [overflow-wrap:anywhere]">{inv.number}</h2>
          {inv.status !== "draft" && inv.status !== "sent" && <p className="mt-1 text-sm font-semibold uppercase">{STATUS_LABEL[inv.status]}</p>}
        </div>
        <dl className="grid grid-cols-[auto_auto] gap-x-4 gap-y-1 text-sm tabular-nums">
          <dt className="text-[var(--muted)] print:text-black/60">Issued</dt><dd>{formatDate(inv.issue_date)}</dd>
          <dt className="text-[var(--muted)] print:text-black/60">Due</dt><dd>{formatDate(inv.due_date)}</dd>
          {inv.paid_on && <><dt className="text-[var(--muted)] print:text-black/60">Paid</dt><dd>{formatDate(inv.paid_on)}</dd></>}
        </dl>
      </header>
      <section className="py-6 text-sm [overflow-wrap:anywhere]">
        <p className="text-xs uppercase tracking-wide text-[var(--muted)] print:text-black/60">Bill to</p>
        <p className="font-medium">{inv.client?.name ?? "Unknown client"}</p>
        {inv.client?.billing_address && <p className="whitespace-pre-line">{inv.client.billing_address}</p>}
        {inv.client?.email && <p>{inv.client.email}</p>}
      </section>
      <div className="-mx-1 overflow-x-auto px-1 print:overflow-visible">
      <table className="w-full min-w-[18rem] text-sm">
        <thead>
          <tr className="border-b border-[var(--border)] text-left text-xs text-[var(--muted)] print:border-black/20 print:text-black/60">
            <th scope="col" className="w-full py-2 font-medium">Description</th>
            <th scope="col" className="py-2 text-right font-medium">Qty</th>
            <th scope="col" className="hidden py-2 text-right font-medium sm:table-cell print:table-cell">Unit price</th>
            <th scope="col" className="hidden py-2 text-right font-medium sm:table-cell print:table-cell">Tax</th>
            <th scope="col" className="py-2 text-right font-medium">Amount</th>
          </tr>
        </thead>
        <tbody>
          {inv.items.length === 0 && <tr><td colSpan={5} className="py-4 text-center text-[var(--muted)]">No line items yet.</td></tr>}
          {inv.items.map((it) => (
            <tr key={it.id} className="border-b border-[var(--border)] align-top print:break-inside-avoid print:border-black/10">
              <td className="py-2 pr-2 [overflow-wrap:anywhere]">{it.description}</td>
              <td className="whitespace-nowrap py-2 pl-3 text-right tabular-nums">{Number(it.quantity)}</td>
              <td className="hidden whitespace-nowrap py-2 pl-3 text-right tabular-nums sm:table-cell print:table-cell">{formatMoney(it.unit_price_minor, inv.currency)}</td>
              <td className="hidden whitespace-nowrap py-2 pl-3 text-right tabular-nums sm:table-cell print:table-cell">{it.tax_rate_bp / 100}%</td>
              <td className="whitespace-nowrap py-2 pl-3 text-right tabular-nums">{formatMoney(it.line_total_minor, inv.currency)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      </div>
      <dl className="ml-auto mt-4 grid w-full max-w-xs grid-cols-[1fr_auto] gap-x-4 gap-y-1 text-sm print:break-inside-avoid">
        <dt className="text-[var(--muted)] print:text-black/60">Subtotal</dt><dd className="text-right tabular-nums">{formatMoney(inv.subtotal_minor, inv.currency)}</dd>
        <dt className="text-[var(--muted)] print:text-black/60">Tax</dt><dd className="text-right tabular-nums">{formatMoney(inv.tax_minor, inv.currency)}</dd>
        <dt className="border-t border-[var(--border)] pt-2 font-semibold print:border-black/20">Total {inv.currency}</dt>
        <dd className="border-t border-[var(--border)] pt-2 text-right text-base font-semibold tabular-nums print:border-black/20">{formatMoney(inv.total_minor, inv.currency)}</dd>
      </dl>
      {inv.notes && <p className="mt-8 whitespace-pre-line border-t [overflow-wrap:anywhere] border-[var(--border)] pt-4 text-sm print:border-black/20">{inv.notes}</p>}
    </article>
  );
}

export function InvoiceDetailView({ ws, number }: { ws: WorkspaceInfo; number: string }) {
  const router = useRouter();
  const qc = useQueryClient();
  const caps = useInvoiceCaps(ws);
  const { data: res, isLoading, error, refetch } = useQuery({ queryKey: invoiceKeys.detail(ws.id, number), queryFn: () => invoicesApi.get(ws.id, number) });
  const [action, setAction] = React.useState<Action | null>(null);
  const [paidOn, setPaidOn] = React.useState(todayIso());
  const inv = res?.data;
  React.useEffect(() => { if (inv) document.title = `${inv.number} · Invoices · ${ws.name}`; }, [inv, ws.name]);

  const run = useMutation({
    mutationFn: async (a: Action) => {
      if (a === "send") return invoicesApi.send(ws.id, number);
      if (a === "paid") return invoicesApi.markPaid(ws.id, number, paidOn);
      if (a === "void") return invoicesApi.void(ws.id, number);
      await invoicesApi.remove(ws.id, number);
      return null;
    },
    onSuccess: (out, a) => {
      qc.invalidateQueries({ queryKey: invoiceKeys.all(ws.id) });
      setAction(null);
      if (a === "delete") { toast.success("Draft deleted"); router.push(`/w/${ws.slug}/invoices`); return; }
      toast.success(out ? `${out.number} is now ${STATUS_LABEL[out.status].toLowerCase()}` : "Done");
    },
    onError: (e) => toast.error(e instanceof ApiError ? e.message : "That didn't work. Try again."),
  });

  const back = <nav aria-label="Breadcrumb" className="mb-2 text-sm text-[var(--muted)] print:hidden"><Link href={`/w/${ws.slug}/invoices`} className="inline-flex items-center gap-1 hover:underline"><ArrowLeft className="size-3" /> Invoices</Link></nav>;
  if (isLoading || caps.loading) return <LoadingRows rows={8} />;
  if (!caps.read) return <>{back}<KiriEmpty title="You don't have access to invoices" icon="receipt" /></>;
  if (error || !inv) return <>{back}<ErrorState error={error} retry={refetch} /></>;
  const allowed = new Set(inv.allowed_transitions);
  const confirm = action ? CONFIRM[action] : null;

  return (
    <>
      <style>{PRINT_CSS}</style>
      {back}
      <header className="mb-6 flex flex-wrap items-center justify-between gap-3 print:hidden">
        <div className="flex min-w-0 items-center gap-3">
          <h1 className="min-w-0 truncate text-2xl font-semibold tabular-nums" title={inv.number}>{inv.number}</h1>
          <Badge className="shrink-0" tone={STATUS_TONE[inv.status]}>{STATUS_LABEL[inv.status]}</Badge>
        </div>
        <div className="flex flex-wrap gap-2">
          {inv.status === "draft" && caps.update && <Button variant="secondary" asChild><Link href={`/w/${ws.slug}/invoices/${inv.number}/edit`}><Pencil /> Edit</Link></Button>}
          {allowed.has("sent") && caps.send && <Button onClick={() => setAction("send")}><Send /> Send</Button>}
          {allowed.has("paid") && caps.markPaid && <Button onClick={() => { setPaidOn(todayIso()); setAction("paid"); }}><CheckCircle2 /> Mark paid</Button>}
          <Button variant="secondary" onClick={() => window.print()}><Printer /> Print</Button>
          {allowed.has("void") && caps.update && <Button variant="ghost" className="text-[var(--danger)]" onClick={() => setAction("void")}><Ban /> Void</Button>}
          {inv.status === "draft" && caps.remove && <Button variant="ghost" className="text-[var(--danger)]" onClick={() => setAction("delete")}><Trash2 /> Delete</Button>}
        </div>
      </header>
      <div className="grid gap-4 lg:grid-cols-3 print:block">
        <div className="min-w-0 lg:col-span-2"><Sheet inv={inv} /></div>
        <div className="grid min-w-0 content-start gap-4 print:hidden">
          <Card><CardContent className="pt-4"><LinkedItemsPanel workspace={ws} entity={{ type: "invoice", id: inv.id }} canEdit={caps.update} /></CardContent></Card>
          <Card>
            <CardHeader><CardTitle>Activity</CardTitle></CardHeader>
            <CardContent><ActivityFeed workspace={ws} scope={{ entity_type: "invoice", entity_id: inv.id }} /></CardContent>
          </Card>
        </div>
      </div>
      <Dialog open={!!action} onOpenChange={(o) => !o && setAction(null)}>
        {confirm && (
          <DialogContent title={confirm.title} description={`${inv.number} · ${formatMoney(inv.total_minor, inv.currency)}. ${confirm.body}`}>
            {action === "paid" && (
              <Field id="inv-paid-on" label="Paid on"><DateInput value={paidOn} min={inv.issue_date} onChange={(e) => setPaidOn(e.target.value)} /></Field>
            )}
            <DialogFooter>
              <Button variant="secondary" onClick={() => setAction(null)}>Cancel</Button>
              <Button variant={action === "void" || action === "delete" ? "danger" : "primary"} loading={run.isPending}
                disabled={action === "paid" && !paidOn} onClick={() => run.mutate(action!)}>{confirm.cta}</Button>
            </DialogFooter>
          </DialogContent>
        )}
      </Dialog>
    </>
  );
}
