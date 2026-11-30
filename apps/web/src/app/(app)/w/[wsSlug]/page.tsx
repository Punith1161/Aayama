"use client";
import { Dashboard } from "@/components/dashboard/dashboard";
import { PageHeader } from "@/sdk/components";
import { useRequiredWorkspace } from "@/sdk/hooks";

export default function WorkspaceDashboardPage() {
  const ws = useRequiredWorkspace();
  return (
    <>
      <PageHeader title={ws.name} description={ws.description || (ws.org_name ? `${ws.org_name} workspace` : "Personal workspace")} />
      <Dashboard workspace={ws} />
    </>
  );
}
