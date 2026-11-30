"use client";
import * as React from "react";
import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import { ErrorState, LoadingRows, defineModule, formatMoney, type WidgetProps } from "@aayama/sdk";
import { claimKeys, claimsApi } from "./api";
import { ReimbursementsPage } from "./page";

function PendingWidget({ workspace: ws }: WidgetProps) {
  const q = useQuery({ queryKey: claimKeys.summary(ws.id), queryFn: () => claimsApi.summary(ws.id) });
  if (q.isLoading) return <LoadingRows rows={2} />;
  if (q.error) return <ErrorState error={q.error} retry={q.refetch} />;
  const s = q.data!;
  const base = `/w/${ws.slug}/reimbursements`;
  const rows = [
    { show: s.awaiting_my_approval > 0, label: "Waiting for your approval", value: String(s.awaiting_my_approval), href: `${base}?view=approvals` },
    { show: s.awaiting_payment > 0, label: "Approved, ready to pay", value: String(s.awaiting_payment), href: `${base}?view=payable` },
    { show: true, label: "Your pending claims", value: s.my_pending ? `${s.my_pending} · ${formatMoney(s.my_pending_minor, s.currency)}` : "None", href: base },
  ].filter((r) => r.show);
  return (
    <ul className="grid gap-2 text-sm">
      {rows.map((r) => (
        <li key={r.label} className="flex min-w-0 items-center justify-between gap-2">
          <Link href={r.href} className="min-w-0 truncate hover:underline" title={r.label}>{r.label}</Link>
          <span className="shrink-0 whitespace-nowrap font-semibold tabular-nums">{r.value}</span>
        </li>
      ))}
    </ul>
  );
}

export default defineModule({
  key: "reimbursements",
  pages: { reimbursements: ReimbursementsPage },
  widgets: { "reimbursements.pending": PendingWidget },
});
