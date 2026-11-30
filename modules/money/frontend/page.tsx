"use client";
import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronLeft, ChevronRight, Download, Pencil, Plus, Trash2 } from "lucide-react";
import { Badge, Button, Card, Input, NativeSelect } from "@aayama/ui";
import {
  ErrorState, LoadingRows, PageHeader, KiriEmpty, formatMoney, toast, usePermission,
  type ModulePageProps, type WorkspaceInfo,
} from "@aayama/sdk";
import { keys, monthLabel, monthOf, moneyApi, paymentLabel, shiftMonth, useMoneyMeta, type Transaction, type TxFilters } from "./api";
import { TransactionDialog } from "./tx-dialog";
import { BudgetsView } from "./budgets";
import { InsightsView } from "./insights";
import { ExpensesView } from "./expenses";

const TABS = [
  { key: "", label: "Transactions" },
  { key: "expenses", label: "Expenses" },
  { key: "budgets", label: "Budgets" },
  { key: "insights", label: "Insights" },
] as const;

export function MonthPicker({ month, onChange }: { month: string; onChange: (m: string) => void }) {
  return (
    <div className="flex shrink-0 items-center gap-1" role="group" aria-label="Month">
      <Button variant="ghost" size="icon-sm" aria-label="Previous month" onClick={() => onChange(shiftMonth(month, -1))}><ChevronLeft /></Button>
      <span className="min-w-32 whitespace-nowrap text-center text-sm font-medium tabular-nums" aria-live="polite">{monthLabel(month)}</span>
      <Button variant="ghost" size="icon-sm" aria-label="Next month" onClick={() => onChange(shiftMonth(month, 1))}><ChevronRight /></Button>
    </div>
  );
}

export function MoneyPage({ workspace: ws, segments, searchParams }: ModulePageProps) {
  const router = useRouter();
  const tab = segments[1] ?? "";
  const month = searchParams.get("month") ?? monthOf();
  const href = (t: string, m = month, extra = "") => `/w/${ws.slug}/money${t ? `/${t}` : ""}?month=${m}${extra}`;
  const canRead = usePermission("money.read");
  const meta = useMoneyMeta(ws);
  return (
    <>
      <PageHeader title="Money" icon="wallet" description="Income, spending and budgets — exact to the paisa."
        actions={tab === "expenses" ? undefined : <MonthPicker month={month} onChange={(m) => router.replace(href(tab, m))} />} />
      <nav aria-label="Money sections" className="mb-4 flex gap-1 overflow-x-auto border-b border-[var(--border)]">
        {TABS.map((t) => (
          <Link key={t.key} href={href(t.key)} aria-current={tab === t.key ? "page" : undefined}
            className={`-mb-px shrink-0 border-b-2 px-3 py-2 text-sm ${tab === t.key ? "border-[var(--accent)] font-medium" : "border-transparent text-[var(--muted)] hover:text-[var(--fg)]"}`}>
            {t.label}
          </Link>
        ))}
      </nav>
      {meta.error ? <ErrorState error={meta.error} retry={meta.refetch} /> : !canRead && !meta.isLoading && !meta.data ? (
        <KiriEmpty title="Not available" description="You don't have access to money in this workspace." icon="wallet" />
      ) : tab === "expenses" ? <ExpensesView ws={ws} />
        : tab === "budgets" ? <BudgetsView ws={ws} month={month} />
        : tab === "insights" ? <InsightsView ws={ws} month={month} />
        : <TransactionsView ws={ws} month={month} searchParams={searchParams} />}
    </>
  );
}

function TransactionsView({ ws, month, searchParams }: { ws: WorkspaceInfo; month: string; searchParams: URLSearchParams }) {
  const router = useRouter();
  const qc = useQueryClient();
  const meta = useMoneyMeta(ws);
  const canCreate = usePermission("money.create");
  const canUpdate = usePermission("money.update");
  const canDelete = usePermission("money.delete");
  const [filters, setFilters] = React.useState<TxFilters>({});
  const f: TxFilters = { month, ...filters };
  const q = useInfiniteQuery({
    queryKey: keys.txs(ws.id, f),
    queryFn: ({ pageParam }) => moneyApi.list(ws.id, { ...f, cursor: pageParam, limit: 50 }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.next_cursor ?? undefined,
  });
  const [creating, setCreating] = React.useState(false);
  const txId = searchParams.get("tx");
  const editing = useQuery({
    queryKey: ["workspace", ws.id, "money", "tx", txId],
    queryFn: () => moneyApi.get(ws.id, txId!),
    enabled: !!txId,
  });
  const closeTx = () => router.replace(`/w/${ws.slug}/money?month=${month}`);
  const remove = useMutation({
    mutationFn: (id: string) => moneyApi.remove(ws.id, id),
    onSuccess: () => { qc.invalidateQueries({ queryKey: keys.all(ws.id) }); toast.success("Transaction deleted"); },
    onError: () => toast.error("Couldn't delete"),
  });
  const exportCsv = useMutation({
    mutationFn: () => moneyApi.exportMonth(ws.id, month),
    onSuccess: (out) => {
      const url = URL.createObjectURL(new Blob([out.content], { type: out.content_type }));
      const a = document.createElement("a");
      a.href = url; a.download = out.filename; a.click();
      URL.revokeObjectURL(url);
    },
    onError: () => toast.error("Couldn't export"),
  });

  const items = q.data?.pages.flatMap((p) => p.items) ?? [];
  const totals = q.data?.pages[0]?.totals ?? [];
  const filtered = !!(filters.category || filters.kind || filters.q);
  const cats = meta.data?.categories ?? [];
  return (
    <>
      <div className="mb-4 flex flex-wrap items-end gap-2">
        <label className="sr-only" htmlFor="tx-q">Search transactions</label>
        <Input id="tx-q" className="w-full sm:w-48" placeholder="Search notes…" value={filters.q ?? ""} onChange={(e) => setFilters({ ...filters, q: e.target.value || undefined })} />
        <label className="sr-only" htmlFor="tx-kind-filter">Type</label>
        <NativeSelect id="tx-kind-filter" className="w-[calc(50%-0.25rem)] sm:w-36" value={filters.kind ?? ""} onChange={(e) => setFilters({ ...filters, kind: e.target.value || undefined })}>
          <option value="">All types</option><option value="expense">Expenses</option><option value="income">Income</option><option value="transfer">Transfers</option>
        </NativeSelect>
        <label className="sr-only" htmlFor="tx-cat-filter">Category</label>
        <NativeSelect id="tx-cat-filter" className="w-[calc(50%-0.25rem)] sm:w-40" value={filters.category ?? ""} onChange={(e) => setFilters({ ...filters, category: e.target.value || undefined })}>
          <option value="">All categories</option>
          {cats.map((c) => <option key={c.id} value={c.name}>{c.name}</option>)}
        </NativeSelect>
        <div className="ml-auto flex flex-wrap gap-2">
          <Button variant="secondary" onClick={() => exportCsv.mutate()} loading={exportCsv.isPending}><Download /> Export CSV</Button>
          {canCreate && <Button onClick={() => setCreating(true)}><Plus /> Add</Button>}
        </div>
      </div>

      {totals.length > 0 && (
        <dl className="mb-4 grid auto-rows-fr grid-cols-1 gap-3 sm:grid-cols-3">
          {totals.slice(0, 1).map((t) => (
            <React.Fragment key={t.currency}>
              <Stat label="Income" value={formatMoney(t.income_minor, t.currency)} tone="success" />
              <Stat label="Spent" value={formatMoney(t.expense_minor, t.currency)} tone="danger" />
              <Stat label="Net" value={formatMoney(t.net_minor, t.currency)} tone={t.net_minor >= 0 ? "success" : "danger"} />
            </React.Fragment>
          ))}
        </dl>
      )}
      {totals.length > 1 && <p className="mb-3 text-xs tabular-nums text-[var(--muted)] [overflow-wrap:anywhere]">Also: {totals.slice(1).map((t) => `${formatMoney(t.net_minor, t.currency)} net in ${t.currency}`).join(", ")}</p>}

      {q.isLoading ? <LoadingRows rows={6} /> : q.error ? <ErrorState error={q.error} retry={q.refetch} /> : items.length === 0 ? (
        <KiriEmpty icon="wallet" title={filtered ? "Nothing matches these filters" : `No transactions in ${monthLabel(month)}`}
          description={filtered ? "Try clearing a filter." : canCreate ? "Add one here, or press ⌘K and type “₹450 lunch”." : "Transactions will appear here."}
          action={filtered ? <Button variant="secondary" onClick={() => setFilters({})}>Clear filters</Button>
            : canCreate ? <Button onClick={() => setCreating(true)}><Plus /> Add a transaction</Button> : undefined} />
      ) : (
        <Card className="overflow-x-auto">
          <table className="w-full min-w-[560px] text-sm">
            <caption className="sr-only">Transactions for {monthLabel(month)}, newest first, with running net</caption>
            <thead className="text-left text-xs text-[var(--muted)]">
              <tr className="border-b border-[var(--border)]">
                <th scope="col" className="px-4 py-2 font-medium">Date</th>
                <th scope="col" className="w-full px-4 py-2 font-medium">Details</th>
                <th scope="col" className="px-4 py-2 text-right font-medium">Amount</th>
                <th scope="col" className="hidden px-4 py-2 text-right font-medium sm:table-cell">Running net</th>
                <th scope="col" className="px-2 py-2"><span className="sr-only">Actions</span></th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--border)]">
              {items.map((t) => <Row key={t.id} ws={ws} t={t} month={month} canEdit={canUpdate} canDelete={canDelete} onDelete={() => remove.mutate(t.id)} />)}
            </tbody>
          </table>
          {q.hasNextPage && (
            <div className="border-t border-[var(--border)] p-3 text-center">
              <Button variant="ghost" size="sm" onClick={() => q.fetchNextPage()} loading={q.isFetchingNextPage}>Load more</Button>
            </div>
          )}
        </Card>
      )}
      <TransactionDialog ws={ws} open={creating} onOpenChange={setCreating} />
      <TransactionDialog ws={ws} open={!!txId && !!editing.data} onOpenChange={(o) => { if (!o) closeTx(); }}
        tx={editing.data?.data} etag={editing.data?.etag} />
      {txId && editing.error && <ErrorState error={editing.error} />}
    </>
  );
}

function Stat({ label, value, tone }: { label: string; value: string; tone: "success" | "danger" }) {
  return (
    <Card className="aay-sheen h-full min-w-0 p-4">
      <dt className="truncate text-xs text-[var(--muted)]">{label}</dt>
      <dd title={value} className={`mt-1 truncate text-lg font-semibold tabular-nums ${tone === "danger" ? "text-[var(--danger)]" : "text-[var(--success)]"}`}>{value}</dd>
    </Card>
  );
}

function Row({ ws, t, month, canEdit, canDelete, onDelete }: { ws: WorkspaceInfo; t: Transaction; month: string; canEdit: boolean; canDelete: boolean; onDelete: () => void }) {
  const sign = t.kind === "income" ? "+" : t.kind === "expense" ? "−" : "";
  return (
    <tr className="hover:bg-[var(--surface-2)]">
      <td className="whitespace-nowrap px-4 py-2 text-[var(--muted)]">{new Date(`${t.occurred_on}T00:00:00`).toLocaleDateString(undefined, { day: "numeric", month: "short" })}</td>
      <td className="w-full max-w-0 px-4 py-2">
        <div className="truncate font-medium" title={t.note || t.category || undefined}>{t.note || t.category || (t.kind === "transfer" ? "Transfer" : "Untitled")}</div>
        <div className="mt-0.5 flex min-w-0 flex-wrap items-center gap-1 text-xs text-[var(--muted)]">
          {t.category && t.note && <Badge>{t.category}</Badge>}
          {t.kind === "transfer" && <Badge tone="accent">Transfer</Badge>}
          {t.kind !== "transfer" && t.payment_method !== "other" && <Badge>{paymentLabel(t.payment_method)}</Badge>}
          {t.account_name && <span className="min-w-0 max-w-[12rem] truncate" title={t.account_name}>{t.account_name}</span>}
          {t.source_ref?.startsWith("invoice:") && <Badge tone="success">From invoice</Badge>}
          {t.source_ref?.startsWith("reimbursement:") && <Badge tone="warning">Reimbursement</Badge>}
        </div>
      </td>
      <td className={`whitespace-nowrap px-4 py-2 text-right font-medium tabular-nums ${t.kind === "income" ? "text-[var(--success)]" : t.kind === "expense" ? "" : "text-[var(--muted)]"}`}>
        {sign}{formatMoney(t.amount_minor, t.currency)}
      </td>
      <td className="hidden whitespace-nowrap px-4 py-2 text-right tabular-nums text-[var(--muted)] sm:table-cell">
        {t.running_net_minor !== null ? formatMoney(t.running_net_minor, t.currency) : "—"}
      </td>
      <td className="whitespace-nowrap px-2 py-2 text-right">
        {canEdit && (
          <Link href={`/w/${ws.slug}/money?month=${month}&tx=${t.id}`} aria-label={`Edit ${t.note || t.category || "transaction"}`}
            className="inline-flex rounded p-1.5 text-[var(--muted)] hover:bg-[var(--surface-3)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]">
            <Pencil className="size-4" aria-hidden />
          </Link>
        )}
        {canDelete && (
          <Button variant="ghost" size="icon-sm" aria-label={`Delete ${t.note || t.category || "transaction"}`}
            onClick={() => { if (window.confirm("Delete this transaction?")) onDelete(); }}><Trash2 /></Button>
        )}
      </td>
    </tr>
  );
}
