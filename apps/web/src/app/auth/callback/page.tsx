"use client";
import * as React from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { supabase } from "@/lib/supabase";

function Callback() {
  const router = useRouter();
  const params = useSearchParams();
  const [error, setError] = React.useState<string>();
  React.useEffect(() => {
    const next = params.get("next");
    const dest = next && next.startsWith("/") && !next.startsWith("//") ? next : "/today";
    const code = params.get("code");
    (async () => {
      if (code) {
        const { error } = await supabase().auth.exchangeCodeForSession(code);
        if (error) return setError(error.message);
      }
      router.replace(dest);
    })();
  }, [params, router]);
  return (
    <main id="main" className="grid min-h-dvh place-items-center">
      <p role="status" className="text-sm text-[var(--muted)]">{error ? `Sign-in failed: ${error}` : "Signing you in…"}</p>
    </main>
  );
}

export default function CallbackPage() {
  return <React.Suspense><Callback /></React.Suspense>;
}
