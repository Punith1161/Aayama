"use client";
import * as React from "react";
import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import { Archive, Mail, Plus, UserPlus, Users } from "lucide-react";
import { Badge, Button, Card } from "@aayama/ui";
import { useOrg, useOrgDetail, orgKey } from "@/components/org/org-context";
import { api } from "@/sdk/api";
import { ErrorState, Icon, LoadingRows, PageHeader, KiriEmpty, RoleChip } from "@/sdk/components";
import { canManageOrg, type JoinRequest, type OrgInvitation } from "@/lib/org-types";
import { useDocumentTitle, useFocusMainHeading } from "@/lib/a11y";

export default function OrgOverview() {
  const org = useOrg();
  const admin = canManageOrg(org.role);
  const detail = useOrgDetail(org.id);
  const invites = useQuery({
    queryKey: orgKey(org.id, "invitations"),
    queryFn: () => api.get<OrgInvitation[]>(`/organisations/${org.id}/invitations`),
    enabled: admin,
  });
  const requests = useQuery({
    queryKey: orgKey(org.id, "join-requests"),
    queryFn: () => api.get<JoinRequest[]>(`/organisations/${org.id}/join-requests`),
    enabled: admin,
  });
  useDocumentTitle(org.name);
  useFocusMainHeading(org.id);
  const pendingInvites = (invites.data ?? []).filter((i) => !i.accepted_at && !i.revoked_at && new Date(i.expires_at) > new Date()).length;
  const workspaces = (detail.data?.workspaces ?? []).filter((w) => w.role);

  return (
    <div className="grid gap-6">
      <PageHeader title={org.name} description={`${org.member_count} ${org.member_count === 1 ? "member" : "members"}`}
        actions={admin ? (
          <>
            <Button asChild variant="secondary" size="sm"><Link href={`/o/${org.slug}/members`}><UserPlus /> Invite</Link></Button>
            <Button asChild size="sm"><Link href={`/onboarding?new=1&org=${org.id}`}><Plus /> Create workspace</Link></Button>
          </>
        ) : undefined} />

      {admin && (
        <div className="grid auto-rows-fr gap-3 sm:grid-cols-3">
          <Card className="flex h-full items-center gap-3 p-4"><Users className="size-5 shrink-0 text-[var(--accent)]" aria-hidden />
            <div className="min-w-0"><p className="text-2xl font-semibold tabular-nums">{org.member_count}</p><p className="text-xs text-[var(--muted)]">Members</p></div></Card>
          <Card className="flex h-full items-center gap-3 p-4"><Mail className="size-5 shrink-0 text-[var(--accent)]" aria-hidden />
            <div className="min-w-0"><p className="text-2xl font-semibold tabular-nums">{invites.isLoading ? "…" : pendingInvites}</p><p className="text-xs text-[var(--muted)]">Pending invitations</p></div></Card>
          <Card className="flex h-full items-center gap-3 p-4"><UserPlus className="size-5 shrink-0 text-[var(--accent)]" aria-hidden />
            <div>
              <p className="text-2xl font-semibold tabular-nums">{requests.isLoading ? "…" : requests.data?.length ?? 0}</p>
              <p className="text-xs text-[var(--muted)]">{(requests.data?.length ?? 0) > 0 ? <Link className="underline" href={`/o/${org.slug}/members#requests`}>Join requests to review</Link> : "Join requests"}</p>
            </div></Card>
        </div>
      )}

      <section aria-labelledby="org-ws" className="grid gap-3">
        <h2 id="org-ws" className="aay-section-title text-sm font-semibold">Workspaces you can open</h2>
        {detail.isLoading ? <LoadingRows rows={3} /> : detail.error ? <ErrorState error={detail.error} retry={detail.refetch} />
          : workspaces.length === 0 ? (
            <KiriEmpty title="No workspaces yet"
              description={admin ? "Create the first workspace for your team." : "An admin will add you to workspaces or projects."}
              action={admin ? <Button asChild size="sm"><Link href={`/onboarding?new=1&org=${org.id}`}><Plus /> Create workspace</Link></Button> : undefined} />
          ) : (
            <ul className="grid auto-rows-fr gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {workspaces.map((w) => (
                <li key={w.id}>
                  <Link href={`/w/${w.slug}`} className="aay-lift flex h-full items-start gap-3 rounded-[var(--radius-lg)] border border-[var(--border)] bg-[var(--surface)] p-4 shadow-[var(--shadow-xs)]">
                    <span className="grid size-9 shrink-0 place-items-center rounded-md text-white" style={{ background: w.color }}><Icon name={w.icon} /></span>
                    <span className="grid min-w-0 gap-1">
                      <span className="truncate font-medium" title={w.name}>{w.name}</span>
                      {w.description && <span className="line-clamp-2 text-xs text-[var(--muted)] [overflow-wrap:anywhere]" title={w.description}>{w.description}</span>}
                      <span className="flex flex-wrap gap-1">{w.role && <RoleChip role={w.role} />}{w.archived_at && <Badge tone="warning"><Archive className="size-3" aria-hidden /> Archived</Badge>}</span>
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          )}
      </section>
    </div>
  );
}
