"use client";
import * as React from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, Plus, Trash2 } from "lucide-react";
import { Badge, Button, Card, Dialog, DialogContent, DialogFooter, Field, NativeSelect } from "@aayama/ui";
import {
  ApiError, ErrorState, LoadingRows, KiriEmpty, formatMoney, parseMoney, toast, usePermission, type WorkspaceInfo,
} from "@aayama/sdk";
import { keys, monthLabel, moneyApi, useMoneyMeta, type Budget } from "./api";
import { MoneyInput } from "./tx-dialog";

const WARN_AT = 80;

export function BudgetBar({ b }: { b: Budget }) {
  const pct = Math.min(100, b.percent);
  const color = b.over ? "var(--danger)" : b.percent >= WARN_AT ? "var(--warning)" : "var(--accent)";
  const label = `${b.category}: ${formatMoney(b.spent_minor, b.currency)} of ${formatMoney(b.amount_minor, b.currency)} spent (${b.percent}%)`;
  return (
    <div role="progressbar" aria-valuenow={Math.min(b.percent, 999)} aria-valuemin={0} aria-valuemax={100} aria-label={label}
      className="h-2 w-full overflow-hidden rounded-full bg-[var(--surface-2)]">
      <div className="h-full rounded-full transition-[width] duration-500 motion-reduce:transition-none" style={{ width: `${pct}%`, background: color }} />
    </div>
  );
}

export function BudgetLine({ b }: { b: Budget }) {
  const left = b.amount_minor - b.spent_minor;
  return (
    <div className="grid gap-1.5">
      <div className="flex min-w-0 items-center justify-between gap-2 text-sm">
        <span className="flex min-w-0 items-center gap-1.5 font-medium">
          <span className="min-w-0 truncate" title={b.category}>{b.category}</span>
          {b.over ? <Badge tone="danger" className="shrink-0"><AlertTriangle className="size-3" aria-hidden /> Over budget</Badge>
            : b.percent >= WARN_AT ? <Badge tone="warning" className="shrink-0">{b.percent}% used</Badge> : null}
        </span>
        <span className="shrink-0 whitespace-nowrap tabular-nums text-[var(--muted)]">{formatMoney(b.spent_minor, b.currency)} / {formatMoney(b.amount_minor, b.currency)}</span>
      </div>
      <BudgetBar b={b} />
      <p className={`text-xs tabular-nums ${left < 0 ? "text-[var(--danger)]" : "text-[var(--muted)]"}`}>
        {left < 0 ? `${formatMoney(-left, b.currency)} over` : `${formatMoney(left, b.currency)} left`}
      </p>
    </div>
  );
}

export function BudgetsView({ ws, month }: { ws: WorkspaceInfo; month: string }) {
  const qc = useQueryClient();
  const canManage = usePermission("budget.manage");
  const q = useQuery({ queryKey: keys.budgets(ws.id, month), queryFn: () => moneyApi.budgets(ws.id, month) });
  const [open, setOpen] = React.useState<Budget | "new" | null>(null);
  const remove = useMutation({
    mutationFn: (id: string) => moneyApi.removeBudget(ws.id, id),
    onSuccess: () => { qc.invalidateQueries({ queryKey: keys.all(ws.id) }); toast.success("Budget removed"); },
  });
  const over = (q.data ?? []).filter((b) => b.over);
  return (
    <>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
        <p className="min-w-0 text-sm text-[var(--muted)]">Monthly limits per category for {monthLabel(month)}.</p>
        {canManage && <Button onClick={() => setOpen("new")}><Plus /> Set budget</Button>}
      </div>
      {over.length > 0 && (
        <div role="alert" className="mb-4 flex items-start gap-2 rounded-[var(--radius-md)] bg-[var(--danger-soft)] p-3 text-sm text-[var(--danger)]">
          <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden />
          <span className="min-w-0 [overflow-wrap:anywhere]">Over budget in {over.map((b) => b.category).join(", ")}.</span>
        </div>
      )}
      {q.isLoading ? <LoadingRows rows={4} /> : q.error ? <ErrorState error={q.error} retry={q.refetch} /> : q.data!.length === 0 ? (
        <KiriEmpty icon="wallet" title="No budgets this month" description={canManage ? "Set a monthly limit for a category and we'll warn you before you go over." : "Budgets set by editors appear here."}
          action={canManage ? <Button onClick={() => setOpen("new")}><Plus /> Set a budget</Button> : undefined} />
      ) : (
        <div className="grid auto-rows-fr gap-3 md:grid-cols-2">
          {q.data!.map((b) => (
            <Card key={b.id} className="flex h-full flex-col justify-between gap-2 p-4">
              <BudgetLine b={b} />
              {canManage && (
                <div className="flex justify-end gap-1">
                  <Button variant="ghost" size="sm" onClick={() => setOpen(b)}>Edit</Button>
                  <Button variant="ghost" size="icon-sm" aria-label={`Remove ${b.category} budget`} onClick={() => remove.mutate(b.id)}><Trash2 /></Button>
                </div>
              )}
            </Card>
          ))}
        </div>
      )}
      <BudgetDialog ws={ws} month={month} budget={open === "new" ? null : open} open={open !== null} onOpenChange={(o) => { if (!o) setOpen(null); }} />
    </>
  );
}

function BudgetDialog({ ws, month, budget, open, onOpenChange }: { ws: WorkspaceInfo; month: string; budget: Budget | null; open: boolean; onOpenChange: (o: boolean) => void }) {
  const qc = useQueryClient();
  const meta = useMoneyMeta(ws);
  const currency = budget?.currency ?? meta.data?.currency ?? "INR";
  const [category, setCategory] = React.useState("");
  const [amount, setAmount] = React.useState("");
  const [lastOpen, setLastOpen] = React.useState(false);
  if (open !== lastOpen) {
    setLastOpen(open);
    if (open) { setCategory(budget?.category ?? ""); setAmount(budget ? String(budget.amount_minor / 100) : ""); }
  }
  const minor = parseMoney(amount, currency);
  const save = useMutation({
    mutationFn: () => moneyApi.putBudget(ws.id, { category, month, amount_minor: minor! }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: keys.all(ws.id) }); onOpenChange(false); toast.success("Budget saved"); },
    onError: (e) => toast.error(e instanceof ApiError ? e.message : "Couldn't save budget"),
  });
  const cats = (meta.data?.categories ?? []).filter((c) => c.kind === "expense");
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent title={budget ? `Edit ${budget.category} budget` : "Set a budget"} description={monthLabel(month)}>
        <form className="grid gap-4" onSubmit={(e) => { e.preventDefault(); if (category && minor && minor > 0) save.mutate(); }}>
          <Field id="b-cat" label="Category">
            <NativeSelect required disabled={!!budget} value={category} onChange={(e) => setCategory(e.target.value)}>
              <option value="">Choose…</option>
              {cats.map((c) => <option key={c.id} value={c.name}>{c.name}</option>)}
            </NativeSelect>
          </Field>
          <Field id="b-amount" label="Monthly limit" error={amount && (!minor || minor <= 0) ? "Enter a positive amount" : undefined}>
            <MoneyInput required currency={currency} value={amount} onChange={(t) => setAmount(t)} placeholder="0.00" />
          </Field>
          <DialogFooter><Button type="submit" loading={save.isPending} disabled={!category || !minor || minor <= 0}>Save budget</Button></DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
