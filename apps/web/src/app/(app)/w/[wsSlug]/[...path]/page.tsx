"use client";
import * as React from "react";
import { useParams, useSearchParams } from "next/navigation";
import { EmptyState } from "@aayama/ui";
import { ErrorState, LoadingRows, PicoEmpty } from "@/sdk/components";
import { useRequiredWorkspace } from "@/sdk/hooks";
import { manifestByNavSegment, useFrontendModule } from "@/lib/modules";

/** Resolves /w/[ws]/<segment>/... to the module that declared `<segment>` in its nav. */
export default function ModuleRoute() {
  const { path } = useParams<{ path: string[] }>();
  const searchParams = useSearchParams();
  const ws = useRequiredWorkspace();
  const segment = path[0]!;
  const manifest = manifestByNavSegment(segment);
  const { data: mod, isLoading, error } = useFrontendModule(manifest?.key);

  React.useEffect(() => {
    if (manifest) document.title = `${manifest.nav.find((n) => n.path.split("/")[0] === segment)?.label ?? manifest.name} · ${ws.name}`;
  }, [manifest, segment, ws.name]);

  if (!manifest) return <EmptyState title="Page not found" description="There's nothing at this address." />;
  if (!ws.modules.includes(manifest.key)) {
    return <PicoEmpty title={`${manifest.name} is not enabled here`} description="A workspace manager can turn it on in Settings → Modules." />;
  }
  if (isLoading) return <LoadingRows />;
  if (error) return <ErrorState error={error} />;
  const Page = mod?.pages?.[segment];
  if (!Page) return <EmptyState title={`${manifest.name}`} description="This module has no page here yet." />;
  return <Page workspace={ws} segments={path} searchParams={new URLSearchParams(searchParams.toString())} />;
}
