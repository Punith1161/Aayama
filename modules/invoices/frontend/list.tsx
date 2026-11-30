"use client";
import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { Plus } from "lucide-react";
import { Badge, Button, Card, NativeSelect, cn } from "@aayama/ui";
import {
  ErrorState, LoadingRows, PageHeader, KiriEmpty, formatMoney, usePermissions, type ModulePageProps, type WorkspaceInfo,
} from "@aayama/sdk";
import { STATUS_LABEL, STATUS_TONE, formatDate, invoiceKeys, invoicesApi, type Invoice, type InvoiceStatus } from "./api";

export function useInvoiceCaps(ws: WorkspaceInfo) {
  const { data, isLoading } = usePermissions(ws.id);
  const has = (c: string) => !!data?.capabilities.includes(c);
  return {
    loading: isLoading, read: has("invoice.read"), create: has("invoice.create"), update: has("invoice.update"),
    remove: has("invoice.delete"), send: has("invoice.send"), markPaid: has("invoice.mark_paid"),
  };
}

export function SummaryCards({ ws }: { ws: WorkspaceInfo }) {
  const { data, isLoading } = useQuery({ queryKey: invoiceKeys.summary(ws.id), queryFn: () => invoicesApi.summary(ws.id), refetchInterval: 60_000 });
  if (isLoading) return <LoadingRows rows={1} />;
  const totals = data?.totals ?? [];
  if (!totals.length) return null;
  return (
    <div className="mb-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
      {totals.map((t) => (
        <React.Fragment key={t.currency}>
          <Card className="p-4">
            <p className="text-xs text-[var(--muted)]">Outstanding · {t.outstanding_count} invoice{t.outstanding_count === 1 ? "" : "s"}</p>
            <p className="text-xl font-semibold tabular-nums">{formatMoney(t.outstanding_minor, t.currency)}</p>
          </Card>
          <Card className={cn("p-4", t.overdue_count > 0 && "border-[var(--danger)]")}>
            <p className="text-xs text-[var(--muted)]">Overdue · {t.overdue_count} invoice{t.overdue_count === 1 ? "" : "s"}</p>
            <p className={cn("text-xl font-semibold tabular-nums", t.overdue_count > 0 && "text-[var(--danger)]")}>{formatMoney(t.overdue_minor, t.currency)}</p>
          </Card>
        </React.Fragment>
      ))}
    </div>
  );
}

export function InvoiceRow({ ws, inv }: { ws: WorkspaceInfo; inv: Invoice }) {
  return (
    <li className="relative grid grid-cols-[1fr_auto] items-center gap-x-3 gap-y-1 px-4 py-3 hover:bg-[var(--surface-2)] sm:grid-cols-[10rem_1fr_8rem_8rem_6rem]">
      <Link href={`/w/${ws.slug}/invoices/${inv.number}`} className="font-medium tabular-nums after:absolute after:inset-0 hover:underline focus-visible:underline">{inv.number}</Link>
      <span className="truncate text-sm text-[var(--muted)] sm:text-[var(--fg)]">{inv.client?.name ?? "Unknown client"}</span>
      <span className="text-xs text-[var(--muted)]">Due {formatDate(inv.due_date)}</span>
      <span className="text-right text-sm font-medium tabular-nums">{formatMoney(inv.total_minor, inv.currency)}</span>
      <span className="justify-self-end"><Badge tone={STATUS_TONE[inv.status]}>{STATUS_LABEL[inv.status]}</Badge></span>
    </li>
  );
}

export function InvoiceList({ workspace: ws, searchParams }: ModulePageProps) {
  const router = useRouter();
  const caps = useInvoiceCaps(ws);
  const status = searchParams.get("status") ?? "";
  const q = useInfiniteQuery({
    queryKey: invoiceKeys.list(ws.id, status),
    queryFn: ({ pageParam }) => invoicesApi.list(ws.id, status || undefined, pageParam),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.next_cursor ?? undefined,
    enabled: caps.read,
  });
  const items = q.data?.pages.flatMap((p) => p.items) ?? [];
  const newHref = `/w/${ws.slug}/invoices/new`;

  let body: React.ReactNode;
  if (caps.loading || (caps.read && q.isLoading)) body = <LoadingRows rows={6} />;
  else if (!caps.read) body = <KiriEmpty title="You don't have access to invoices" description="Ask a workspace manager for access." icon="receipt" />;
  else if (q.error) body = <ErrorState error={q.error} retry={q.refetch} />;
  else if (!items.length && !status) {
    body = <KiriEmpty title="No invoices yet" icon="receipt"
      description={caps.create ? "Create your first invoice — numbers, totals and due dates are worked out for you." : "Invoices will appear here once someone creates them."}
      action={caps.create ? <Button asChild><Link href={newHref}><Plus /> Create an invoice</Link></Button> : undefined} />;
  } else if (!items.length) {
    body = <p className="rounded-[var(--radius-lg)] border border-dashed border-[var(--border)] p-6 text-center text-sm text-[var(--muted)]">No {STATUS_LABEL[status as InvoiceStatus]?.toLowerCase() ?? ""} invoices.</p>;
  } else {
    body = (
      <Card>
        <div className="hidden grid-cols-[10rem_1fr_8rem_8rem_6rem] gap-3 border-b border-[var(--border)] px-4 py-2 text-xs font-medium text-[var(--muted)] sm:grid" aria-hidden>
          <span>Number</span><span>Client</span><span>Due</span><span className="text-right">Total</span><span className="text-right">Status</span>
        </div>
        <ul className="divide-y divide-[var(--border)]">{items.map((inv) => <InvoiceRow key={inv.id} ws={ws} inv={inv} />)}</ul>
        {q.hasNextPage && (
          <div className="border-t border-[var(--border)] p-3 text-center">
            <Button variant="ghost" size="sm" onClick={() => q.fetchNextPage()} loading={q.isFetchingNextPage}>Load more</Button>
          </div>
        )}
      </Card>
    );
  }

  return (
    <>
      <PageHeader title="Invoices" icon="receipt" description="Bill clients and keep track of what's owed."
        actions={<>
          {caps.read && (
            <>
              <label htmlFor="inv-status" className="sr-only">Filter by status</label>
              <NativeSelect id="inv-status" className="w-36" value={status}
                onChange={(e) => router.replace(`/w/${ws.slug}/invoices${e.target.value ? `?status=${e.target.value}` : ""}`)}>
                <option value="">All statuses</option>
                {Object.entries(STATUS_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
              </NativeSelect>
            </>
          )}
          {caps.create && <Button asChild><Link href={newHref}><Plus /> New invoice</Link></Button>}
        </>} />
      {caps.read && <SummaryCards ws={ws} />}
      {body}
    </>
  );
}
