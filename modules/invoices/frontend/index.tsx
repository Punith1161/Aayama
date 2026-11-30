"use client";
import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import { Badge } from "@aayama/ui";
import {
  LoadingRows, defineModule, formatMoney, usePermission, type ModulePageProps, type WidgetProps, type WorkspaceInfo,
} from "@aayama/sdk";
import { STATUS_LABEL, STATUS_TONE, formatDate, invoiceKeys, invoicesApi } from "./api";
import { InvoiceDetailView } from "./detail";
import { InvoiceEditor } from "./editor";
import { InvoiceList } from "./list";

/** /w/[ws]/invoices · /invoices/new · /invoices/[number] · /invoices/[number]/edit */
function InvoicesPage(props: ModulePageProps) {
  const [, ref, sub] = props.segments;
  if (ref === "new") return <InvoiceEditor ws={props.workspace} />;
  if (ref && sub === "edit") return <InvoiceEditor ws={props.workspace} invoiceRef={decodeURIComponent(ref)} />;
  if (ref) return <InvoiceDetailView ws={props.workspace} number={decodeURIComponent(ref)} />;
  return <InvoiceList {...props} />;
}

/** Widgets read the Invoices API only; the dashboard never imports this module (phase-6 gate). */
function useSummary(ws: WorkspaceInfo, enabled: boolean) {
  return useQuery({
    queryKey: invoiceKeys.summary(ws.id), queryFn: () => invoicesApi.summary(ws.id), enabled,
    refetchInterval: 60_000, refetchOnWindowFocus: true,
  });
}

function OutstandingWidget({ workspace: ws }: WidgetProps) {
  const canRead = usePermission("invoice.read", { workspaceId: ws.id });
  const { data, isLoading, error } = useSummary(ws, canRead);
  if (!canRead) return <p className="text-sm text-[var(--muted)]">Not available.</p>;
  if (isLoading) return <LoadingRows rows={2} />;
  if (error) return <p className="text-sm text-[var(--danger)]">Couldn&apos;t load invoices.</p>;
  if (!data?.totals.length) {
    return <p className="text-sm text-[var(--muted)]">Nothing outstanding. <Link className="underline" href={`/w/${ws.slug}/invoices`}>View invoices</Link></p>;
  }
  return (
    <ul className="grid gap-3">
      {data.totals.map((t) => (
        <li key={t.currency}>
          <Link href={`/w/${ws.slug}/invoices?status=sent`} className="block truncate hover:underline">
            <span className="text-2xl font-semibold tabular-nums">{formatMoney(t.outstanding_minor, t.currency)}</span>
          </Link>
          <p className="text-xs tabular-nums text-[var(--muted)]">
            {t.outstanding_count} awaiting payment{t.overdue_count > 0 && <> · <span className="text-[var(--danger)]">{t.overdue_count} overdue ({formatMoney(t.overdue_minor, t.currency)})</span></>}
          </p>
        </li>
      ))}
    </ul>
  );
}

function OverdueWidget({ workspace: ws, size }: WidgetProps) {
  const canRead = usePermission("invoice.read", { workspaceId: ws.id });
  const { data, isLoading, error } = useSummary(ws, canRead);
  if (!canRead) return <p className="text-sm text-[var(--muted)]">Not available.</p>;
  if (isLoading) return <LoadingRows rows={3} />;
  if (error) return <p className="text-sm text-[var(--danger)]">Couldn&apos;t load invoices.</p>;
  const overdue = (data?.attention ?? []).filter((i) => i.status === "overdue");
  if (!overdue.length) return <p className="text-sm text-[var(--muted)]">No overdue invoices. Nice.</p>;
  return (
    <ul className="grid gap-2">
      {overdue.slice(0, Math.max(3, size.h * 2)).map((i) => (
        <li key={i.id} className="flex min-w-0 items-baseline gap-2 text-sm">
          <Link href={`/w/${ws.slug}/invoices/${i.number}`} className="shrink-0 font-medium tabular-nums hover:underline">{i.number}</Link>
          <span className="min-w-0 flex-1 truncate text-[var(--muted)]" title={i.client?.name}>{i.client?.name}</span>
          <span className="shrink-0 whitespace-nowrap tabular-nums text-[var(--danger)]">{formatMoney(i.total_minor, i.currency)}</span>
        </li>
      ))}
    </ul>
  );
}

function TodayInvoices({ workspace: ws }: { workspace: WorkspaceInfo }) {
  const canRead = usePermission("invoice.read", { workspaceId: ws.id });
  const { data } = useSummary(ws, canRead);
  const due = data?.attention ?? [];
  if (!canRead || !due.length) return null;
  return (
    <section aria-labelledby={`today-inv-${ws.id}`} className="grid gap-2">
      <h3 id={`today-inv-${ws.id}`} className="text-sm font-medium">Invoices due</h3>
      <ul className="grid gap-1">
        {due.map((i) => (
          <li key={i.id} className="flex min-w-0 flex-wrap items-center gap-2 text-sm">
            <Link href={`/w/${ws.slug}/invoices/${i.number}`} className="shrink-0 font-medium tabular-nums hover:underline">{i.number}</Link>
            <span className="min-w-0 max-w-[16rem] truncate text-[var(--muted)]" title={i.client?.name}>{i.client?.name}</span>
            <span className="ml-auto whitespace-nowrap tabular-nums">{formatMoney(i.total_minor, i.currency)}</span>
            <Badge tone={STATUS_TONE[i.status]}>{i.due_date === data?.today ? "Due today" : `${STATUS_LABEL[i.status]} · ${formatDate(i.due_date)}`}</Badge>
          </li>
        ))}
      </ul>
    </section>
  );
}

export default defineModule({
  key: "invoices",
  pages: { invoices: InvoicesPage },
  widgets: { "invoices.outstanding": OutstandingWidget, "invoices.overdue": OverdueWidget },
  Today: TodayInvoices,
});
