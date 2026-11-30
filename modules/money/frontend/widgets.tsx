"use client";
import * as React from "react";
import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import { ErrorState, LoadingRows, formatMoney, type WidgetProps, type WorkspaceInfo } from "@aayama/sdk";
import { keys, localToday, monthOf, moneyApi } from "./api";
import { BudgetLine } from "./budgets";

export function MonthSummaryWidget({ workspace: ws }: WidgetProps) {
  const q = useQuery({ queryKey: keys.summary(ws.id), queryFn: () => moneyApi.summary(ws.id) });
  if (q.isLoading) return <LoadingRows rows={3} />;
  if (q.error) return <ErrorState error={q.error} retry={q.refetch} />;
  const s = q.data!;
  const rows = [
    { label: "Income", v: s.income_minor, cls: "text-[var(--success)]" },
    { label: "Spent", v: s.expense_minor, cls: "text-[var(--danger)]" },
    { label: "Net", v: s.net_minor, cls: s.net_minor >= 0 ? "text-[var(--success)]" : "text-[var(--danger)]" },
  ];
  return (
    <dl className="grid grid-cols-3 gap-2">
      {rows.map((r) => (
        <div key={r.label} className="min-w-0">
          <dt className="truncate text-xs text-[var(--muted)]">{r.label}</dt>
          <dd title={formatMoney(r.v, s.currency)} className={`truncate text-base font-semibold tabular-nums ${r.cls}`}>{formatMoney(r.v, s.currency)}</dd>
        </div>
      ))}
      <div className="col-span-3 text-xs tabular-nums text-[var(--muted)] [overflow-wrap:anywhere]">Today: {formatMoney(s.today_expense_minor, s.currency)} spent · <Link className="underline" href={`/w/${ws.slug}/money`}>Open Money</Link></div>
    </dl>
  );
}

export function BudgetsWidget({ workspace: ws, size }: WidgetProps) {
  const month = monthOf();
  const q = useQuery({ queryKey: keys.budgets(ws.id, month), queryFn: () => moneyApi.budgets(ws.id, month) });
  if (q.isLoading) return <LoadingRows rows={3} />;
  if (q.error) return <ErrorState error={q.error} retry={q.refetch} />;
  if (!q.data!.length) return <p className="text-sm text-[var(--muted)]">No budgets this month. <Link className="underline" href={`/w/${ws.slug}/money/budgets`}>Set one</Link></p>;
  const sorted = [...q.data!].sort((a, b) => b.percent - a.percent).slice(0, Math.max(2, size.h - 1));
  return <div className="grid gap-3">{sorted.map((b) => <BudgetLine key={b.id} b={b} />)}</div>;
}

export function RecentWidget({ workspace: ws, size }: WidgetProps) {
  const limit = Math.max(3, size.h * 2);
  const q = useQuery({ queryKey: keys.txs(ws.id, { recent: limit }), queryFn: () => moneyApi.list(ws.id, { limit }) });
  if (q.isLoading) return <LoadingRows rows={3} />;
  if (q.error) return <ErrorState error={q.error} retry={q.refetch} />;
  if (!q.data!.items.length) return <p className="text-sm text-[var(--muted)]">No transactions yet. Press ⌘K and type “₹450 lunch”.</p>;
  return (
    <ul className="divide-y divide-[var(--border)] text-sm">
      {q.data!.items.map((t) => (
        <li key={t.id} className="flex items-center justify-between gap-2 py-1.5">
          <Link className="min-w-0 truncate hover:underline" title={t.note || t.category || t.kind} href={`/w/${ws.slug}/money?tx=${t.id}`}>{t.note || t.category || t.kind}</Link>
          <span className={`shrink-0 whitespace-nowrap tabular-nums ${t.kind === "income" ? "text-[var(--success)]" : ""}`}>
            {t.kind === "income" ? "+" : t.kind === "expense" ? "−" : ""}{formatMoney(t.amount_minor, t.currency)}
          </span>
        </li>
      ))}
    </ul>
  );
}

export function MoneyToday({ workspace: ws }: { workspace: WorkspaceInfo }) {
  const today = localToday();
  const q = useQuery({
    queryKey: keys.txs(ws.id, { today }),
    queryFn: () => moneyApi.list(ws.id, { month: monthOf(), kind: "expense", limit: 200 }),
  });
  if (q.isLoading) return <LoadingRows rows={1} />;
  if (q.error) return null;
  const items = q.data!.items.filter((t) => t.occurred_on === today);
  const byCur = new Map<string, number>();
  for (const t of items) byCur.set(t.currency, (byCur.get(t.currency) ?? 0) + t.amount_minor);
  return (
    <section aria-label="Today's spending">
      <h3 className="mb-1 text-sm font-medium">Spending today</h3>
      {items.length === 0 ? <p className="text-sm text-[var(--muted)]">Nothing spent yet today.</p> : (
        <p className="text-sm [overflow-wrap:anywhere]">
          <span className="font-semibold tabular-nums">{[...byCur].map(([c, v]) => formatMoney(v, c)).join(" + ")}</span>
          <span className="text-[var(--muted)]"> across {items.length} {items.length === 1 ? "expense" : "expenses"} · </span>
          <Link className="underline" href={`/w/${ws.slug}/money`}>Details</Link>
        </p>
      )}
    </section>
  );
}
