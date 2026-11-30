"use client";
import * as React from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Button, Dialog, DialogContent, DialogFooter, Field, Input, Textarea } from "@aayama/ui";
import { ApiError, newIdempotencyKey, parseMoney, toast, useMe, type WorkspaceInfo } from "@aayama/sdk";
import { clientKeys, clientsApi, type ClientDetail, type ClientInput } from "./api";

interface FormState {
  name: string; company: string; email: string; phone: string; billing_address: string; tax_id: string;
  currency: string; rate: string; payment_terms_days: string; notes: string;
}

function initial(c: ClientDetail | null | undefined, fallbackCurrency: string): FormState {
  const cur = c?.currency ?? fallbackCurrency;
  const exp = ["JPY", "KRW"].includes(cur) ? 0 : 2;
  return {
    name: c?.name ?? "", company: c?.company ?? "", email: c?.email ?? "", phone: c?.phone ?? "",
    billing_address: c?.billing_address ?? "", tax_id: c?.tax_id ?? "", currency: cur,
    rate: c?.default_rate_minor != null ? (c.default_rate_minor / 10 ** exp).toFixed(exp) : "",
    payment_terms_days: String(c?.payment_terms_days ?? 15), notes: c?.notes ?? "",
  };
}

/** Create (client = null) or edit a client. Money is parsed to integer minor units with parseMoney. */
export function ClientFormDialog({ ws, client, etag, open, onOpenChange, onSaved }: {
  ws: WorkspaceInfo; client?: ClientDetail | null; etag?: string | null; open: boolean;
  onOpenChange: (o: boolean) => void; onSaved?: (c: ClientDetail) => void;
}) {
  const qc = useQueryClient();
  const { data: me } = useMe();
  const fallback = me?.user.currency ?? "INR";
  const [f, setF] = React.useState<FormState>(() => initial(client, fallback));
  const [idem, setIdem] = React.useState(newIdempotencyKey);
  React.useEffect(() => { if (open) { setF(initial(client, fallback)); setIdem(newIdempotencyKey()); } }, [open, client, fallback]);

  const currency = f.currency.trim().toUpperCase();
  const currencyError = /^[A-Z]{3}$/.test(currency) ? undefined : "Use a 3-letter code like INR or USD";
  const rate = f.rate.trim() ? parseMoney(f.rate, currency) : null;
  const rateError = f.rate.trim() && (rate === null || rate < 0) ? "Enter an amount like 1500 or 1,500.50" : undefined;
  const terms = Number(f.payment_terms_days);
  const termsError = Number.isInteger(terms) && terms >= 0 && terms <= 365 ? undefined : "Between 0 and 365 days";

  const save = useMutation({
    mutationFn: async () => {
      const body: ClientInput = {
        name: f.name.trim(), company: f.company, email: f.email.trim(), phone: f.phone, billing_address: f.billing_address,
        tax_id: f.tax_id, currency, default_rate_minor: rate, payment_terms_days: terms, notes: f.notes,
      };
      if (client) return (await clientsApi.update(ws.id, client.id, body, etag)).data;
      return clientsApi.create(ws.id, body, idem);
    },
    onSuccess: (c) => {
      qc.invalidateQueries({ queryKey: clientKeys.all(ws.id) });
      toast.success(client ? "Client saved" : `Added ${c.name}`);
      onOpenChange(false);
      onSaved?.(c);
    },
    onError: (e) => toast.error(e instanceof ApiError && e.status === 412
      ? "Someone else changed this client. Reload to see their changes."
      : e instanceof ApiError ? e.message : "Couldn't save the client"),
  });
  const invalid = !f.name.trim() || !!currencyError || !!rateError || !!termsError;
  const set = (k: keyof FormState) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => setF({ ...f, [k]: e.target.value });

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent wide title={client ? `Edit ${client.name}` : "New client"}
        description={client ? undefined : "Who you bill. Payment terms set the default due date on new invoices."}>
        <form className="grid gap-4" onSubmit={(e) => { e.preventDefault(); if (!invalid) save.mutate(); }}>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field id="cl-name" label="Name"><Input autoFocus required maxLength={200} value={f.name} onChange={set("name")} placeholder="Acme Studios" /></Field>
            <Field id="cl-company" label="Company"><Input maxLength={200} value={f.company} onChange={set("company")} /></Field>
            <Field id="cl-email" label="Billing email"><Input type="email" maxLength={320} value={f.email} onChange={set("email")} /></Field>
            <Field id="cl-phone" label="Phone"><Input type="tel" maxLength={50} value={f.phone} onChange={set("phone")} /></Field>
          </div>
          <Field id="cl-address" label="Billing address"><Textarea rows={3} maxLength={2000} value={f.billing_address} onChange={set("billing_address")} /></Field>
          <div className="grid gap-3 sm:grid-cols-4">
            <Field id="cl-tax" label="Tax ID"><Input maxLength={64} value={f.tax_id} onChange={set("tax_id")} placeholder="GSTIN / VAT" /></Field>
            <Field id="cl-cur" label="Currency" error={currencyError}><Input maxLength={3} value={f.currency} onChange={set("currency")} className="uppercase" /></Field>
            <Field id="cl-rate" label="Default rate" hint="Per hour, optional" error={rateError}><Input inputMode="decimal" value={f.rate} onChange={set("rate")} placeholder="0.00" /></Field>
            <Field id="cl-terms" label="Payment terms (days)" error={termsError}><Input type="number" min={0} max={365} value={f.payment_terms_days} onChange={set("payment_terms_days")} /></Field>
          </div>
          <Field id="cl-notes" label="Notes"><Textarea rows={3} maxLength={10000} value={f.notes} onChange={set("notes")} /></Field>
          <DialogFooter>
            <Button type="button" variant="secondary" onClick={() => onOpenChange(false)}>Cancel</Button>
            <Button type="submit" loading={save.isPending} disabled={invalid}>{client ? "Save changes" : "Add client"}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
