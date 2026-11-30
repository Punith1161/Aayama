"use client";
import * as React from "react";
import { useQuery } from "@tanstack/react-query";
import { api } from "@/sdk/api";
import type { OrganisationInfo } from "@/sdk/types";
import type { OrgDetail } from "@/lib/org-types";

const OrgContext = React.createContext<OrganisationInfo | null>(null);

export function OrgProvider({ org, children }: { org: OrganisationInfo; children: React.ReactNode }) {
  return <OrgContext.Provider value={org}>{children}</OrgContext.Provider>;
}

/** The organisation from the URL (`/o/[orgSlug]`), with the caller's role from /me. */
export function useOrg(): OrganisationInfo {
  const org = React.useContext(OrgContext);
  if (!org) throw new Error("useOrg must be used under /o/[orgSlug]");
  return org;
}

export const orgKey = (orgId: string, ...rest: unknown[]) => ["org", orgId, ...rest] as const;

export function useOrgDetail(orgId: string) {
  return useQuery({ queryKey: orgKey(orgId), queryFn: () => api.get<OrgDetail>(`/organisations/${orgId}`) });
}
