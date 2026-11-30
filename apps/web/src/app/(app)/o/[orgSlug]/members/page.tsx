"use client";
import * as React from "react";
import { useOrg, useOrgDetail } from "@/components/org/org-context";
import { InvitationsPanel, JoinCodesPanel, JoinRequestsPanel, MembersTable } from "@/components/org/members-panels";
import { PageHeader, KiriEmpty } from "@/sdk/components";
import { useMe } from "@/sdk/hooks";
import { canManageOrg } from "@/lib/org-types";
import { LiveRegion, useAnnouncer, useDocumentTitle, useFocusMainHeading } from "@/lib/a11y";

export default function OrgMembersPage() {
  const org = useOrg();
  const { data: me } = useMe();
  const admin = canManageOrg(org.role);
  const detail = useOrgDetail(org.id);
  const [msg, announce] = useAnnouncer();
  useDocumentTitle(`Members · ${org.name}`);
  useFocusMainHeading(org.id);

  return (
    <div className="grid gap-6">
      <LiveRegion message={msg} />
      <PageHeader title="Members" description={admin ? "Manage roles, join codes, requests and invitations." : `People in ${org.name}.`} icon="users" />
      {org.role === "guest" ? (
        <KiriEmpty title="Members are hidden for guests" description="Guests only see the projects they're added to." />
      ) : (
        <MembersTable org={org} meId={me?.user.id ?? ""} announce={announce} />
      )}
      {admin && (
        <div className="grid gap-6 xl:grid-cols-2">
          <div className="grid min-w-0 content-start gap-6">
            <JoinRequestsPanel org={org} announce={announce} />
            <JoinCodesPanel org={org} workspaces={detail.data?.workspaces ?? []} announce={announce} />
          </div>
          <InvitationsPanel org={org} announce={announce} />
        </div>
      )}
    </div>
  );
}
