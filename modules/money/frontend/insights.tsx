"use client";
import * as React from "react";
import { useQuery } from "@tanstack/react-query";
import { Bar, BarChart, CartesianGrid, Legend, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { Button, Card, CardContent, CardHeader, CardTitle } from "@aayama/ui";
import { ErrorState, LoadingRows, KiriEmpty, formatMoney, type WorkspaceInfo } from "@aayama/sdk";
import { keys, monthLabel, moneyApi, type Summary } from "./api";

export const exp = (c: string) => (["JPY", "KRW"].includes(c) ? 0 : 2);
/** Chart axes need numbers; the conversion is for display only (storage stays integer minor units). */
export const major = (minor: number, c: string) => minor / 10 ** exp(c);

export function compact(v: number, c: string) {
  return new Intl.NumberFormat(undefined, { style: "currency", currency: c, notation: "compact", maximumFractionDigits: 1 }).format(v);
}

export function InsightsView({ ws, month }: { ws: WorkspaceInfo; month: string }) {
  const q = useQuery({ queryKey: keys.summary(ws.id, month), queryFn: () => moneyApi.summary(ws.id, month) });
  const [tables, setTables] = React.useState(false);
  if (q.isLoading) return <LoadingRows rows={6} />;
  if (q.error) return <ErrorState error={q.error} retry={q.refetch} />;
  const s = q.data!;
  const empty = s.trend.every((t) => !t.income_minor && !t.expense_minor);
  if (empty) return <KiriEmpty icon="wallet" title="No data to chart yet" description="Charts appear once you record some income or spending." />;
  return (
    <div className="grid gap-4">
      <div className="flex justify-end">
        <Button variant="ghost" size="sm" aria-pressed={tables} onClick={() => setTables(!tables)}>{tables ? "Show charts" : "Show as tables"}</Button>
      </div>
      <div className="grid gap-4 lg:grid-cols-2">
        <Card className="h-full">
          <CardHeader><CardTitle>Spending by category · {monthLabel(month)}</CardTitle></CardHeader>
          <CardContent>{tables ? <CategoryTable s={s} /> : <CategoryChart s={s} />}</CardContent>
        </Card>
        <Card className="h-full">
          <CardHeader><CardTitle>Income vs spending · last {s.trend.length} months</CardTitle></CardHeader>
          <CardContent>{tables ? <TrendTable s={s} /> : <TrendChart s={s} />}</CardContent>
        </Card>
      </div>
    </div>
  );
}

function CategoryChart({ s }: { s: Summary }) {
  if (!s.by_category.length) return <p className="text-sm text-[var(--muted)]">No spending this month.</p>;
  const data = s.by_category.map((c) => ({ name: c.category, value: major(c.amount_minor, s.currency) }));
  const desc = s.by_category.map((c) => `${c.category} ${formatMoney(c.amount_minor, s.currency)}`).join(", ");
  return (
    <figure role="img" aria-label={`Spending by category: ${desc}`} style={{ height: Math.max(180, data.length * 34) }}>
      <ResponsiveContainer width="100%" height="100%">
        <BarChart data={data} layout="vertical" margin={{ left: 8, right: 16 }}>
          <CartesianGrid horizontal={false} stroke="var(--border)" />
          <XAxis type="number" tickFormatter={(v: number) => compact(v, s.currency)} stroke="var(--muted)" fontSize={12} />
          <YAxis type="category" dataKey="name" width={100} stroke="var(--muted)" fontSize={12} />
          <Tooltip formatter={(v) => formatMoney(Math.round(Number(v) * 10 ** exp(s.currency)), s.currency)} contentStyle={{ background: "var(--surface)", border: "1px solid var(--border)" }} />
          <Bar dataKey="value" name="Spent" fill="var(--accent)" radius={[0, 4, 4, 0]} isAnimationActive={false} />
        </BarChart>
      </ResponsiveContainer>
    </figure>
  );
}

function TrendChart({ s }: { s: Summary }) {
  const data = s.trend.map((t) => ({ month: monthLabel(t.month.slice(0, 7), "short"), income: major(t.income_minor, s.currency), expense: major(t.expense_minor, s.currency) }));
  const desc = s.trend.map((t) => `${monthLabel(t.month.slice(0, 7), "short")}: income ${formatMoney(t.income_minor, s.currency)}, spent ${formatMoney(t.expense_minor, s.currency)}`).join("; ");
  return (
    <figure role="img" aria-label={`Income versus spending by month. ${desc}`} style={{ height: 260 }}>
      <ResponsiveContainer width="100%" height="100%">
        <BarChart data={data} margin={{ right: 8 }}>
          <CartesianGrid vertical={false} stroke="var(--border)" />
          <XAxis dataKey="month" stroke="var(--muted)" fontSize={12} />
          <YAxis tickFormatter={(v: number) => compact(v, s.currency)} stroke="var(--muted)" fontSize={12} width={64} />
          <Tooltip formatter={(v) => formatMoney(Math.round(Number(v) * 10 ** exp(s.currency)), s.currency)} contentStyle={{ background: "var(--surface)", border: "1px solid var(--border)" }} />
          <Legend />
          <Bar dataKey="income" name="Income" fill="var(--success)" radius={[4, 4, 0, 0]} isAnimationActive={false} />
          <Bar dataKey="expense" name="Spent" fill="var(--danger)" radius={[4, 4, 0, 0]} isAnimationActive={false} />
        </BarChart>
      </ResponsiveContainer>
    </figure>
  );
}

function CategoryTable({ s }: { s: Summary }) {
  return (
    <table className="w-full text-sm">
      <caption className="sr-only">Spending by category</caption>
      <thead><tr className="text-left text-xs text-[var(--muted)]"><th scope="col" className="w-full py-1">Category</th><th scope="col" className="py-1 text-right">Spent</th></tr></thead>
      <tbody>{s.by_category.map((c) => <tr key={c.category} className="border-t border-[var(--border)]"><td className="max-w-0 truncate py-1.5 pr-3" title={c.category}>{c.category}</td><td className="whitespace-nowrap py-1.5 text-right tabular-nums">{formatMoney(c.amount_minor, s.currency)}</td></tr>)}</tbody>
    </table>
  );
}

function TrendTable({ s }: { s: Summary }) {
  return (
    <div className="overflow-x-auto">
    <table className="w-full min-w-[22rem] text-sm">
      <caption className="sr-only">Income and spending by month</caption>
      <thead><tr className="text-left text-xs text-[var(--muted)]"><th scope="col" className="py-1">Month</th><th scope="col" className="py-1 text-right">Income</th><th scope="col" className="py-1 text-right">Spent</th><th scope="col" className="py-1 text-right">Net</th></tr></thead>
      <tbody>{s.trend.map((t) => (
        <tr key={t.month} className="border-t border-[var(--border)]">
          <td className="whitespace-nowrap py-1.5">{monthLabel(t.month.slice(0, 7), "short")}</td>
          <td className="whitespace-nowrap py-1.5 pl-3 text-right tabular-nums">{formatMoney(t.income_minor, s.currency)}</td>
          <td className="whitespace-nowrap py-1.5 pl-3 text-right tabular-nums">{formatMoney(t.expense_minor, s.currency)}</td>
          <td className="whitespace-nowrap py-1.5 pl-3 text-right tabular-nums">{formatMoney(t.income_minor - t.expense_minor, s.currency)}</td>
        </tr>))}
      </tbody>
    </table>
    </div>
  );
}
