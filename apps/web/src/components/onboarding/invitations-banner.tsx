"use client";
import * as React from "react";
import { useRouter } from "next/navigation";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { MailCheck } from "lucide-react";
import { toast } from "sonner";
import { Button, Card } from "@aayama/ui";
import { ApiError, api } from "@/sdk/api";
import { qk } from "@/sdk/hooks";
import type { Me } from "@/sdk/types";

/**
 * First-time users who were invited to an organisation see the invitation right away,
 * so "create account → accept → land in the team's workspace" takes one click.
 */
export function InvitationsBanner({ invitations }: { invitations: Me["invitations"] }) {
  const qc = useQueryClient();
  const router = useRouter();
  const accept = useMutation({
    mutationFn: (id: string) => api.post(`/me/invitations/${id}/accept`),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: qk.me });
      const me = qc.getQueryData<Me>(qk.me);
      const first = me?.workspaces.find((w) => !w.archived_at);
      toast.success("You've joined the organisation");
      router.replace(first ? `/w/${first.slug}` : "/today");
    },
    onError: (e) => toast.error(e instanceof ApiError ? e.message : "Couldn't accept the invitation"),
  });
  if (!invitations.length) return null;
  return (
    <Card className="grid gap-3 border-[var(--accent)]/40 bg-[var(--accent-soft)] p-4" role="region" aria-label="Invitations">
      <div className="flex items-center gap-2 font-medium"><MailCheck className="size-4" aria-hidden /> You've been invited</div>
      <ul className="grid gap-2">
        {invitations.map((i) => (
          <li key={i.id} className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-sm"><strong>{i.org_name}</strong> — as {i.role}</span>
            <Button size="sm" onClick={() => accept.mutate(i.id)} loading={accept.isPending && accept.variables === i.id}>Accept and continue</Button>
          </li>
        ))}
      </ul>
      <p className="text-xs text-[var(--muted)]">Or skip this and set up your own workspace below — you can accept later from your account page.</p>
    </Card>
  );
}
