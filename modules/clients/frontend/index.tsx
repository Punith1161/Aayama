"use client";
import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import { formatDistanceToNow } from "date-fns";
import { LoadingRows, defineModule, usePermission, type ModulePageProps, type WidgetProps } from "@aayama/sdk";
import { clientKeys, clientsApi } from "./api";
import { ClientDetailView, ClientList } from "./pages";

function ClientsPage(props: ModulePageProps) {
  const id = props.searchParams.get("client");
  return id ? <ClientDetailView workspace={props.workspace} clientId={id} /> : <ClientList {...props} />;
}

function RecentClients({ workspace: ws, size }: WidgetProps) {
  const canRead = usePermission("client.read", { workspaceId: ws.id });
  const limit = Math.max(3, Math.min(10, size.h * 2));
  const { data, isLoading, error } = useQuery({
    queryKey: [...clientKeys.recent(ws.id), limit],
    queryFn: () => clientsApi.recent(ws.id, limit),
    enabled: canRead,
  });
  if (!canRead) return <p className="text-sm text-[var(--muted)]">Not available.</p>;
  if (isLoading) return <LoadingRows rows={3} />;
  if (error) return <p className="text-sm text-[var(--danger)]">Couldn&apos;t load clients.</p>;
  if (!data?.length) {
    return <p className="text-sm text-[var(--muted)]">No clients yet. <Link className="underline" href={`/w/${ws.slug}/clients`}>Add one</Link></p>;
  }
  return (
    <ul className="grid gap-2">
      {data.map((c) => (
        <li key={c.id} className="flex items-baseline gap-2 text-sm">
          <Link href={`/w/${ws.slug}/clients?client=${c.id}`} title={c.name} className="min-w-0 flex-1 truncate font-medium hover:underline">{c.name}</Link>
          <time className="shrink-0 text-xs text-[var(--muted)]" dateTime={c.updated_at}>{formatDistanceToNow(new Date(c.updated_at), { addSuffix: true })}</time>
        </li>
      ))}
    </ul>
  );
}

export default defineModule({
  key: "clients",
  pages: { clients: ClientsPage },
  widgets: { "clients.recent": RecentClients },
});
