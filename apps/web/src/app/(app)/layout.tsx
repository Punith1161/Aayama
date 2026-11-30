"use client";
import * as React from "react";
import { usePathname, useRouter } from "next/navigation";
import { useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/lib/supabase";
import { useMe } from "@/sdk/hooks";
import { ApiError } from "@/sdk/api";
import { Pico } from "@/sdk/components";

/** Client-side auth gate: no session → /login; no workspace yet → /onboarding. */
export default function AppLayout({ children }: { children: React.ReactNode }) {
  const router = useRouter();
  const pathname = usePathname();
  const qc = useQueryClient();
  const [session, setSession] = React.useState<"loading" | "in" | "out">("loading");

  React.useEffect(() => {
    const sb = supabase();
    sb.auth.getSession().then(({ data }) => setSession(data.session ? "in" : "out"));
    const { data: sub } = sb.auth.onAuthStateChange((event, s) => {
      setSession(s ? "in" : "out");
      if (event === "SIGNED_OUT") qc.clear();
    });
    return () => sub.subscription.unsubscribe();
  }, [qc]);

  React.useEffect(() => {
    if (session === "out") router.replace(`/login?next=${encodeURIComponent(pathname)}`);
  }, [session, pathname, router]);

  const me = useMe();
  const onboardingFree = pathname.startsWith("/onboarding") || pathname.startsWith("/join") || pathname.startsWith("/account");
  React.useEffect(() => {
    if (me.data?.needs_onboarding && !onboardingFree) router.replace("/onboarding");
  }, [me.data, onboardingFree, router]);

  if (session !== "in" || me.isLoading) {
    return <div className="grid min-h-dvh place-items-center" aria-busy="true"><Pico size={56} /><span className="sr-only">Loading</span></div>;
  }
  if (me.error) {
    const msg = me.error instanceof ApiError && me.error.status === 401 ? "Your session expired." : "We couldn't reach Aayama.";
    return (
      <div className="grid min-h-dvh place-items-center text-center">
        <div className="grid gap-2"><p>{msg}</p><button className="underline" onClick={() => supabase().auth.signOut()}>Sign in again</button></div>
      </div>
    );
  }
  return <>{children}</>;
}
