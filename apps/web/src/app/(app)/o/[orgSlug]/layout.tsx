"use client";
import * as React from "react";
import Link from "next/link";
import { useParams, usePathname, useRouter } from "next/navigation";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { cn } from "@aayama/ui";
import { AppShell } from "@/components/shell/app-shell";
import { OrgAvatar } from "@/components/org/join-widgets";
import { OrgProvider } from "@/components/org/org-context";
import { api } from "@/sdk/api";
import { ErrorState, LoadingRows, RoleChip } from "@/sdk/components";
import { qk, useMe } from "@/sdk/hooks";
import type { OrgDetail } from "@/lib/org-types";

const TABS = [
  { path: "", label: "Overview" },
  { path: "/members", label: "Members" },
  { path: "/settings", label: "Settings" },
];

export default function OrgLayout({ children }: { children: React.ReactNode }) {
  const { orgSlug } = useParams<{ orgSlug: string }>();
  const pathname = usePathname();
  const router = useRouter();
  const { data: me } = useMe();
  const org = me?.organisations.find((o) => o.slug === orgSlug) ?? null;

  // Unknown slug: an old URL (slug history → redirect) or no access.
  const lookup = useQuery({
    queryKey: ["org-by-slug", orgSlug],
    queryFn: () => api.get<OrgDetail>(`/organisations/by-slug/${orgSlug}`),
    enabled: !!me && !org,
    retry: false,
  });
  const qc = useQueryClient();
  React.useEffect(() => {
    // Member of it but /me is stale (e.g. just joined): refresh.
    if (lookup.data && !lookup.data.redirected) void qc.invalidateQueries({ queryKey: qk.me });
  }, [lookup.data, qc]);
  React.useEffect(() => {
    if (lookup.data?.redirected) router.replace(pathname.replace(`/o/${orgSlug}`, `/o/${lookup.data.slug}`));
  }, [lookup.data, pathname, router, orgSlug]);

  const base = `/o/${orgSlug}`;
  return (
    <AppShell workspace={null}>
      {org ? (
        <OrgProvider org={org}>
          <div className="mb-4 flex flex-wrap items-center gap-3">
            <OrgAvatar name={org.name} logo={org.logo_url} size={36} />
            <p className="min-w-0 truncate text-sm text-[var(--muted)]" title={org.name}><span className="font-medium text-[var(--fg)]">{org.name}</span> · organisation</p>
            <RoleChip role={org.role} />
          </div>
          <nav aria-label="Organisation" className="mb-6 flex gap-1 overflow-x-auto border-b border-[var(--border)]">
            {TABS.map((t) => {
              const href = `${base}${t.path}`;
              const active = pathname === href;
              return (
                <Link key={t.label} href={href} aria-current={active ? "page" : undefined}
                  className={cn("-mb-px whitespace-nowrap border-b-2 px-3 py-2 text-sm", active ? "border-[var(--accent)] font-medium text-[var(--fg)]" : "border-transparent text-[var(--muted)] hover:text-[var(--fg)]")}>
                  {t.label}
                </Link>
              );
            })}
          </nav>
          {children}
        </OrgProvider>
      ) : lookup.isLoading || lookup.data ? <LoadingRows /> : <ErrorState error={lookup.error} />}
    </AppShell>
  );
}
