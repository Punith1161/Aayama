"use client";
import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { FileText, Plus } from "lucide-react";
import {
  Badge, Button, Card, Dialog, DialogContent, DialogFooter, Field, Input, Textarea,
  DateInput,
} from "@aayama/ui";
import {
  ApiError, ErrorState, LoadingRows, OwnerAvatar, PageHeader, KiriEmpty, formatMoney, newIdempotencyKey, parseMoney,
  toast, useMe, usePermission, type ModulePageProps, type WorkspaceInfo,
} from "@aayama/sdk";
import { STATUS_LABEL, STATUS_TONE, claimKeys, claimsApi, uploadReceipt, type Claim, type Scope } from "./api";

function useCurrency(ws: WorkspaceInfo) {
  const q = useQuery({ queryKey: claimKeys.summary(ws.id), queryFn: () => claimsApi.summary(ws.id), staleTime: 30_000 });
  return { currency: q.data?.currency ?? "INR", summary: q.data };
}

export function ReimbursementsPage({ workspace: ws, searchParams }: ModulePageProps) {
  const router = useRouter();
  const canCreate = usePermission("reimbursement.create");
  const canApprove = usePermission("reimbursement.approve");
  const canPay = usePermission("reimbursement.pay");
  const { summary } = useCurrency(ws);
  const scope = (searchParams.get("view") as Scope | null) ?? "mine";
  const claimId = searchParams.get("claim");
  const [creating, setCreating] = React.useState(false);
  const tabs: { key: Scope; label: string; count?: number; show: boolean }[] = [
    { key: "mine", label: "My claims", show: true },
    { key: "approvals", label: "Approvals", count: summary?.awaiting_my_approval, show: canApprove || (summary?.awaiting_my_approval ?? 0) > 0 },
    { key: "payable", label: "To pay", count: summary?.awaiting_payment, show: canPay },
  ];
  const href = (q: string) => `/w/${ws.slug}/reimbursements${q}`;
  return (
    <>
      <PageHeader title="Reimbursements" icon="banknote" description="Claim back what you spent for work. Approved claims are paid into Money."
        actions={canCreate ? <Button onClick={() => setCreating(true)}><Plus /> New claim</Button> : undefined} />
      <nav aria-label="Claim lists" className="mb-4 flex gap-1 overflow-x-auto border-b border-[var(--border)]">
        {tabs.filter((t) => t.show).map((t) => (
          <Link key={t.key} href={href(t.key === "mine" ? "" : `?view=${t.key}`)} aria-current={scope === t.key ? "page" : undefined}
            className={`-mb-px flex shrink-0 items-center gap-1.5 whitespace-nowrap border-b-2 px-3 py-2 text-sm ${scope === t.key ? "border-[var(--accent)] font-medium" : "border-transparent text-[var(--muted)] hover:text-[var(--fg)]"}`}>
            {t.label}{!!t.count && <Badge tone="warning">{t.count}</Badge>}
          </Link>
        ))}
      </nav>
      <ClaimList ws={ws} scope={scope} onNew={canCreate ? () => setCreating(true) : undefined} />
      <NewClaimDialog ws={ws} open={creating} onOpenChange={setCreating} />
      <ClaimDetail ws={ws} claimId={claimId} onClose={() => router.replace(href(scope === "mine" ? "" : `?view=${scope}`))} />
    </>
  );
}

function ClaimList({ ws, scope, onNew }: { ws: WorkspaceInfo; scope: Scope; onNew?: () => void }) {
  const q = useQuery({ queryKey: claimKeys.list(ws.id, scope), queryFn: () => claimsApi.list(ws.id, scope) });
  if (q.isLoading) return <LoadingRows rows={5} />;
  if (q.error) return <ErrorState error={q.error} retry={q.refetch} />;
  const items = q.data!.items;
  if (!items.length) {
    const empty = {
      mine: { title: "No claims yet", description: "Spent your own money on something for work? Submit a claim with the receipt." },
      approvals: { title: "Nothing waiting for you", description: "Claims you can approve show up here once they're submitted." },
      payable: { title: "Nothing to pay", description: "Approved claims appear here, ready to be paid." },
    }[scope];
    return <KiriEmpty icon="banknote" {...empty} action={scope === "mine" && onNew ? <Button onClick={onNew}><Plus /> New claim</Button> : undefined} />;
  }
  return (
    <Card>
      <ul className="divide-y divide-[var(--border)]">
        {items.map((c) => (
          <li key={c.id} className="relative flex items-center gap-3 px-4 py-3 transition-colors hover:bg-[var(--surface-2)]">
            {scope !== "mine" && <span className="shrink-0"><OwnerAvatar person={c.claimant} /></span>}
            <div className="min-w-0 flex-1">
              <Link href={`/w/${ws.slug}/reimbursements?${scope === "mine" ? "" : `view=${scope}&`}claim=${c.id}`} title={c.title} className="block truncate font-medium after:absolute after:inset-0 hover:underline">{c.title}</Link>
              <p className="truncate text-xs text-[var(--muted)]">
                {scope !== "mine" && `${c.claimant.display_name} · `}{new Date(`${c.spent_on}T00:00:00`).toLocaleDateString()}
                {c.category && ` · ${c.category}`}{c.project_name && ` · ${c.project_name}`}
              </p>
            </div>
            <span className="shrink-0 whitespace-nowrap font-medium tabular-nums">{formatMoney(c.amount_minor, c.currency)}</span>
            <Badge className="shrink-0" tone={STATUS_TONE[c.status]}>{STATUS_LABEL[c.status]}</Badge>
          </li>
        ))}
      </ul>
    </Card>
  );
}

function NewClaimDialog({ ws, open, onOpenChange }: { ws: WorkspaceInfo; open: boolean; onOpenChange: (o: boolean) => void }) {
  const qc = useQueryClient();
  const { currency } = useCurrency(ws);
  const today = new Date().toISOString().slice(0, 10);
  const [form, setForm] = React.useState({ title: "", amount: "", category: "", spent_on: today, notes: "" });
  const [file, setFile] = React.useState<File | null>(null);
  const [idem, setIdem] = React.useState(newIdempotencyKey);
  const [wasOpen, setWasOpen] = React.useState(open);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) { setForm({ title: "", amount: "", category: "", spent_on: today, notes: "" }); setFile(null); setIdem(newIdempotencyKey()); }
  }
  const minor = parseMoney(form.amount, currency);
  const save = useMutation({
    mutationFn: async (submit: boolean) => {
      const c = await claimsApi.create(ws.id, {
        title: form.title.trim(), amount_minor: minor, currency, category: form.category.trim(), spent_on: form.spent_on,
        notes: form.notes.trim(), submit: false,
      }, idem);
      if (file) {
        try { await uploadReceipt(ws.id, c.id, file); } catch { toast.error("The claim was saved, but the receipt didn't upload. Try again from the claim."); }
      }
      return submit ? claimsApi.action(ws.id, c.id, "submit") : c;
    },
    onSuccess: (c) => {
      qc.invalidateQueries({ queryKey: claimKeys.all(ws.id) });
      onOpenChange(false);
      toast.success(c.status === "submitted" ? "Claim submitted for approval" : "Draft saved");
    },
    onError: (e) => toast.error(e instanceof ApiError ? e.message : "Couldn't save the claim"),
  });
  const valid = !!form.title.trim() && !!minor && minor > 0 && !!form.spent_on;
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent title="New claim" description="Attach the receipt so your approver can check it.">
        <form className="grid gap-4" onSubmit={(e) => { e.preventDefault(); if (valid) save.mutate(true); }}>
          <Field id="c-title" label="What was it for?"><Input autoFocus required maxLength={200} value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} placeholder="Taxi to client office" /></Field>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Field id="c-amount" label={`Amount (${currency})`} error={form.amount && (!minor || minor <= 0) ? "Enter a positive amount" : undefined}>
              <Input inputMode="decimal" required value={form.amount} onChange={(e) => setForm({ ...form, amount: e.target.value })} placeholder="0.00" />
            </Field>
            <Field id="c-date" label="Spent on"><DateInput required max={today} value={form.spent_on} onChange={(e) => setForm({ ...form, spent_on: e.target.value })} /></Field>
          </div>
          <Field id="c-cat" label="Category" hint="Used when the payment is recorded in Money, e.g. Travel"><Input maxLength={40} value={form.category} onChange={(e) => setForm({ ...form, category: e.target.value })} /></Field>
          <Field id="c-notes" label="Notes"><Textarea rows={2} maxLength={2000} value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} /></Field>
          <Field id="c-receipt" label="Receipt" hint="Image or PDF, up to 25 MB">
            <Input type="file" accept="image/*,application/pdf" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
          </Field>
          <DialogFooter>
            <Button type="button" variant="secondary" disabled={!valid || save.isPending} onClick={() => save.mutate(false)}>Save draft</Button>
            <Button type="submit" loading={save.isPending} disabled={!valid}>Submit</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function ClaimDetail({ ws, claimId, onClose }: { ws: WorkspaceInfo; claimId: string | null; onClose: () => void }) {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: claimKeys.one(ws.id, claimId ?? ""), queryFn: () => claimsApi.get(ws.id, claimId!), enabled: !!claimId });
  const [note, setNote] = React.useState("");
  const act = useMutation({
    mutationFn: (a: "submit" | "approve" | "reject" | "pay") => claimsApi.action(ws.id, claimId!, a, note),
    onSuccess: (c) => {
      qc.invalidateQueries({ queryKey: claimKeys.all(ws.id) });
      qc.invalidateQueries({ queryKey: ["workspace", ws.id, "money"] });
      setNote("");
      toast.success(`Claim ${STATUS_LABEL[c.status].toLowerCase()}`);
    },
    onError: (e) => toast.error(e instanceof ApiError ? e.message : "Couldn't update the claim"),
  });
  const remove = useMutation({
    mutationFn: () => claimsApi.remove(ws.id, claimId!),
    onSuccess: () => { qc.invalidateQueries({ queryKey: claimKeys.all(ws.id) }); onClose(); toast.success("Draft deleted"); },
  });
  const openReceipt = useMutation({
    mutationFn: () => claimsApi.receiptLink(ws.id, claimId!),
    onSuccess: (l) => window.open(l.url, "_blank", "noopener,noreferrer"),
    onError: () => toast.error("Couldn't open the receipt"),
  });
  const attach = useMutation({
    mutationFn: (f: File) => uploadReceipt(ws.id, claimId!, f),
    onSuccess: () => { qc.invalidateQueries({ queryKey: claimKeys.all(ws.id) }); toast.success("Receipt attached"); },
    onError: () => toast.error("Receipt upload failed"),
  });
  const { data: me } = useMe();
  const c: Claim | undefined = q.data;
  return (
    <Dialog open={!!claimId} onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent title={c?.title ?? "Claim"} description={c ? `${c.claimant.display_name} · ${STATUS_LABEL[c.status]}` : undefined} wide>
        {q.isLoading ? <LoadingRows rows={3} /> : q.error ? <ErrorState error={q.error} /> : c && (
          <div className="grid gap-4">
            <dl className="grid grid-cols-2 gap-3 text-sm sm:grid-cols-4 [&>div]:min-w-0">
              <div><dt className="text-xs text-[var(--muted)]">Amount</dt><dd className="truncate font-semibold tabular-nums">{formatMoney(c.amount_minor, c.currency)}</dd></div>
              <div><dt className="text-xs text-[var(--muted)]">Spent on</dt><dd className="tabular-nums">{new Date(`${c.spent_on}T00:00:00`).toLocaleDateString()}</dd></div>
              <div><dt className="text-xs text-[var(--muted)]">Category</dt><dd className="truncate" title={c.category || undefined}>{c.category || "—"}</dd></div>
              <div><dt className="text-xs text-[var(--muted)]">Status</dt><dd><Badge tone={STATUS_TONE[c.status]}>{STATUS_LABEL[c.status]}</Badge></dd></div>
            </dl>
            {c.project_name && <p className="text-sm [overflow-wrap:anywhere]">Project: <span className="font-medium">{c.project_name}</span></p>}
            {c.notes && <p className="whitespace-pre-wrap text-sm [overflow-wrap:anywhere]">{c.notes}</p>}
            <div className="flex flex-wrap items-center gap-2 text-sm">
              <FileText className="size-4 shrink-0 text-[var(--muted)]" aria-hidden />
              {c.has_receipt
                ? <Button variant="link" className="h-auto min-w-0 max-w-full whitespace-normal text-left [overflow-wrap:anywhere]" onClick={() => openReceipt.mutate()} loading={openReceipt.isPending}>View receipt{c.receipt_name ? ` (${c.receipt_name})` : ""}</Button>
                : <span className="text-[var(--muted)]">No receipt attached</span>}
              {c.claimant.id === me?.user.id && ["draft", "rejected", "submitted"].includes(c.status) ? (
                <label className="ml-auto cursor-pointer text-sm text-[var(--accent)] underline-offset-4 hover:underline">
                  {c.has_receipt ? "Replace" : "Attach"} receipt
                  <input type="file" className="sr-only" accept="image/*,application/pdf" onChange={(e) => { const f = e.target.files?.[0]; if (f) attach.mutate(f); }} />
                </label>
              ) : null}
            </div>
            {c.decided_by && (
              <p className="rounded-[var(--radius-md)] bg-[var(--surface-2)] p-3 text-sm [overflow-wrap:anywhere]">
                {c.status === "rejected" ? "Rejected" : "Approved"} by {c.decided_by.display_name}{c.decided_at && ` on ${new Date(c.decided_at).toLocaleDateString()}`}
                {c.decision_note && <>: “{c.decision_note}”</>}
              </p>
            )}
            {c.status === "paid" && c.transaction_id && (
              <p className="text-sm">Paid {c.paid_at && new Date(c.paid_at).toLocaleDateString()} · <Link className="underline" href={`/w/${ws.slug}/money?tx=${c.transaction_id}`}>View in Money</Link></p>
            )}
            {c.can_approve && (
              <Field id="decision-note" label="Note for the claimant" hint="Required when rejecting">
                <Textarea rows={2} maxLength={1000} value={note} onChange={(e) => setNote(e.target.value)} />
              </Field>
            )}
            <DialogFooter>
              {c.can_edit && c.status === "draft" && <Button variant="ghost" onClick={() => { if (window.confirm("Delete this draft?")) remove.mutate(); }}>Delete draft</Button>}
              {c.can_edit && <Button onClick={() => act.mutate("submit")} loading={act.isPending}>{c.status === "rejected" ? "Resubmit" : "Submit"}</Button>}
              {c.can_approve && <>
                <Button variant="danger" disabled={!note.trim()} onClick={() => act.mutate("reject")} loading={act.isPending}>Reject</Button>
                <Button onClick={() => act.mutate("approve")} loading={act.isPending}>Approve</Button>
              </>}
              {c.can_pay && <Button onClick={() => act.mutate("pay")} loading={act.isPending}>Mark paid</Button>}
            </DialogFooter>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
