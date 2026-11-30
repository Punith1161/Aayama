"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { cn } from "@aayama/ui";
import { PageHeader } from "@/sdk/components";
import { useRequiredWorkspace } from "@/sdk/hooks";

export default function SettingsLayout({ children }: { children: React.ReactNode }) {
  const ws = useRequiredWorkspace();
  const pathname = usePathname();
  const base = `/w/${ws.slug}/settings`;
  const tabs = [
    { href: base, label: "General" },
    { href: `${base}/modules`, label: "Modules" },
    ...(ws.type === "organisation" ? [{ href: `${base}/members`, label: "Members" }] : []),
    { href: `${base}/connectivity`, label: "Connectivity" },
  ];
  return (
    <>
      <PageHeader title="Settings" description={ws.name} icon="settings" />
      <nav aria-label="Settings sections" className="mb-6 flex gap-1 overflow-x-auto border-b border-[var(--border)]">
        {tabs.map((t) => {
          const active = pathname === t.href;
          return (
            <Link key={t.href} href={t.href} aria-current={active ? "page" : undefined}
              className={cn("-mb-px whitespace-nowrap border-b-2 border-transparent px-3 py-2 text-sm text-[var(--muted)] hover:text-[var(--fg)]", active && "border-[var(--accent)] text-[var(--fg)]")}>
              {t.label}
            </Link>
          );
        })}
      </nav>
      {children}
    </>
  );
}
