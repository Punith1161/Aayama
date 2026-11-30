"use client";
import * as React from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Button, Dialog, DialogContent, DialogFooter, Field, Input, NativeSelect } from "@aayama/ui";
import { ApiError, formatMoney, newIdempotencyKey, parseMoney, toast, type WorkspaceInfo } from "@aayama/sdk";
import { PAYMENT_METHODS, keys, localToday, moneyApi, useMoneyMeta, type Kind, type PaymentMethod, type Transaction } from "./api";

/** Money input: the user types "1,234.50"; we keep integer minor units (parseMoney), never floats. */
export function MoneyInput({ id, value, onChange, currency, ...rest }: {
  id?: string; value: string; onChange: (text: string, minor: number | null) => void; currency: string;
} & Omit<React.InputHTMLAttributes<HTMLInputElement>, "value" | "onChange">) {
  return (
    <div className="relative">
      <Input id={id} inputMode="decimal" autoComplete="off" value={value} {...rest}
        onChange={(e) => onChange(e.target.value, parseMoney(e.target.value, currency))} className="pr-14" />
      <span className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-xs text-[var(--muted)]">{currency}</span>
    </div>
  );
}

function minorToText(minor: number, currency: string) {
  const exp = ["JPY", "KRW"].includes(currency) ? 0 : 2;
  return exp ? (minor / 10 ** exp).toFixed(exp) : String(minor);
}

export function TransactionDialog({ ws, open, onOpenChange, tx, etag }: {
  ws: WorkspaceInfo; open: boolean; onOpenChange: (o: boolean) => void; tx?: Transaction | null; etag?: string | null;
}) {
  const qc = useQueryClient();
  const meta = useMoneyMeta(ws);
  const currency = tx?.currency ?? meta.data?.currency ?? "INR";
  const blank = React.useCallback(() => ({
    kind: (tx?.kind ?? "expense") as Kind,
    amount: tx ? minorToText(tx.amount_minor, tx.currency) : "",
    category: tx?.category ?? "",
    account_id: tx?.account_id ?? "",
    to_account_id: tx?.to_account_id ?? "",
    occurred_on: tx?.occurred_on ?? meta.data?.today ?? localToday(),
    note: tx?.note ?? "",
    payment_method: (tx?.payment_method ?? "other") as PaymentMethod,
  }), [tx, meta.data?.today]);
  const [form, setForm] = React.useState(blank);
  const [idem, setIdem] = React.useState(newIdempotencyKey);
  React.useEffect(() => { if (open) { setForm(blank()); setIdem(newIdempotencyKey()); } }, [open, blank]);
  const amountMinor = parseMoney(form.amount, currency);
  const amountError = form.amount && (amountMinor === null || amountMinor <= 0) ? "Enter a positive amount, e.g. 450 or 1,234.50" : undefined;

  const save = useMutation({
    mutationFn: async () => {
      const body: Record<string, unknown> = {
        kind: form.kind, amount_minor: amountMinor, category: form.kind === "transfer" ? "" : form.category,
        account_id: form.account_id || null, to_account_id: form.kind === "transfer" ? form.to_account_id || null : null,
        occurred_on: form.occurred_on, note: form.note.trim(),
      };
      if (form.kind !== "transfer") body.payment_method = form.payment_method;
      if (tx) return (await moneyApi.update(ws.id, tx.id, body, etag)).data;
      return moneyApi.create(ws.id, { ...body, currency }, idem);
    },
    onSuccess: (t) => {
      qc.invalidateQueries({ queryKey: keys.all(ws.id) });
      onOpenChange(false);
      toast.success(`${tx ? "Updated" : "Recorded"} ${formatMoney(t.amount_minor, t.currency)}`);
    },
    onError: (e) => toast.error(e instanceof ApiError ? (e.status === 412 ? "Someone else changed this. Reopen it and try again." : e.message) : "Couldn't save"),
  });

  const cats = (meta.data?.categories ?? []).filter((c) => c.kind === form.kind);
  const accounts = (meta.data?.accounts ?? []).filter((a) => !a.archived_at && a.currency === currency);
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent title={tx ? "Edit transaction" : "Add transaction"} description="Amounts are stored exactly — no rounding.">
        <form className="grid gap-4" onSubmit={(e) => { e.preventDefault(); if (amountMinor && amountMinor > 0) save.mutate(); }}>
          <fieldset className="grid grid-cols-3 gap-1 rounded-[var(--radius-md)] bg-[var(--surface-2)] p-1">
            <legend className="sr-only">Type</legend>
            {(["expense", "income", "transfer"] as const).map((k) => (
              <label key={k} className={`cursor-pointer rounded-[var(--radius-sm,6px)] px-2 py-1.5 text-center text-sm capitalize focus-within:ring-2 focus-within:ring-[var(--ring)] ${form.kind === k ? "bg-[var(--surface)] font-medium shadow-sm" : "text-[var(--muted)]"}`}>
                <input type="radio" name="tx-kind" value={k} checked={form.kind === k} className="sr-only"
                  onChange={() => setForm({ ...form, kind: k, category: "" })} />{k}
              </label>
            ))}
          </fieldset>
          <Field id="tx-amount" label="Amount" error={amountError}>
            <MoneyInput autoFocus required currency={currency} value={form.amount} placeholder="0.00"
              onChange={(text) => setForm({ ...form, amount: text })} />
          </Field>
          {form.kind !== "transfer" && (
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <Field id="tx-category" label="Category">
                <NativeSelect value={form.category} onChange={(e) => setForm({ ...form, category: e.target.value })}>
                  <option value="">Uncategorised</option>
                  {cats.map((c) => <option key={c.id} value={c.name}>{c.name}</option>)}
                  {form.category && !cats.some((c) => c.name === form.category) && <option value={form.category}>{form.category}</option>}
                </NativeSelect>
              </Field>
              <Field id="tx-payment" label={form.kind === "income" ? "Received via" : "Paid with"}>
                <NativeSelect value={form.payment_method} onChange={(e) => setForm({ ...form, payment_method: e.target.value as PaymentMethod })}>
                  {PAYMENT_METHODS.map((p) => <option key={p.value} value={p.value}>{p.label}</option>)}
                </NativeSelect>
              </Field>
            </div>
          )}
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Field id="tx-account" label={form.kind === "transfer" ? "From account" : "Account"}>
              <NativeSelect value={form.account_id} required={form.kind === "transfer"} onChange={(e) => setForm({ ...form, account_id: e.target.value })}>
                <option value="">{form.kind === "transfer" ? "Choose…" : "None"}</option>
                {accounts.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
              </NativeSelect>
            </Field>
            {form.kind === "transfer" ? (
              <Field id="tx-to" label="To account">
                <NativeSelect value={form.to_account_id} required onChange={(e) => setForm({ ...form, to_account_id: e.target.value })}>
                  <option value="">Choose…</option>
                  {accounts.filter((a) => a.id !== form.account_id).map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
                </NativeSelect>
              </Field>
            ) : (
              <Field id="tx-date" label="Date"><Input type="date" required value={form.occurred_on} onChange={(e) => setForm({ ...form, occurred_on: e.target.value })} /></Field>
            )}
          </div>
          {form.kind === "transfer" && (
            <Field id="tx-date" label="Date"><Input type="date" required value={form.occurred_on} onChange={(e) => setForm({ ...form, occurred_on: e.target.value })} /></Field>
          )}
          <Field id="tx-note" label="Note"><Input maxLength={500} value={form.note} onChange={(e) => setForm({ ...form, note: e.target.value })} placeholder="Lunch with team" /></Field>
          <DialogFooter>
            <Button type="submit" loading={save.isPending} disabled={!amountMinor || amountMinor <= 0}>{tx ? "Save changes" : "Add transaction"}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
