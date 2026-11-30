"use client";
import * as React from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { toast } from "sonner";
import { Spinner } from "@aayama/ui";
import { ApiError, api } from "@/sdk/api";

interface CallbackResult { provider: string; provider_name: string; workspace_slug: string; connected: boolean; message: string }

/**
 * OAuth redirect target ({APP_BASE_URL}/connect/callback) for every Connectivity provider.
 * The state starts with the workspace id; the API checks the rest (single use, 10-minute expiry,
 * same user and workspace, PKCE verifier) before exchanging the code on the server.
 */
function Callback() {
  const router = useRouter();
  const params = useSearchParams();
  const started = React.useRef(false);
  const [message, setMessage] = React.useState("Finishing the connection…");

  React.useEffect(() => {
    if (started.current) return;      // authorization codes are single use: never post twice
    started.current = true;
    const state = params.get("state") ?? "";
    const wsId = state.split(".")[0] ?? "";
    const code = params.get("code");
    const error = params.get("error");
    if (!/^[0-9a-f-]{36}$/i.test(wsId) || (!code && !error)) {
      toast.error("This sign-in link is incomplete. Start again from Settings → Connectivity.");
      router.replace("/");
      return;
    }
    api.post<CallbackResult>(`/workspaces/${wsId}/connectivity/oauth/callback`, {
      state, code: code ?? null, error: error ?? null, error_description: params.get("error_description")?.slice(0, 1000) ?? null,
    }).then((r) => {
      if (r.connected) toast.success(r.message); else toast.error(r.message);
      router.replace(`/w/${r.workspace_slug}/settings/connectivity`);
    }).catch((e) => {
      const msg = e instanceof ApiError ? e.message : "Couldn't finish the connection";
      setMessage(msg);
      toast.error(msg);
      router.replace("/");
    });
  }, [params, router]);

  return (
    <main className="grid min-h-[60vh] place-items-center p-6">
      <p role="status" className="flex items-center gap-2 text-sm text-[var(--muted)]"><Spinner /> {message}</p>
    </main>
  );
}

export default function ConnectCallbackPage() {
  return (
    <React.Suspense fallback={<main className="grid min-h-[60vh] place-items-center p-6"><Spinner /></main>}>
      <Callback />
    </React.Suspense>
  );
}
