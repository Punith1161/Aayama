"use client";
import * as React from "react";
import { usePathname, useRouter } from "next/navigation";
import { useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/lib/supabase";
import { useMe } from "@/sdk/hooks";
import { ApiError } from "@/sdk/api";
import { Pico } from "@/sdk/components";

/** Paths an account without a workspace may still visit. */
const ONBOARDING_FREE = ["/onboarding", "/join", "/account", "/o/"];

/**
 * Client-side auth gate: no session → /login. With `redirectToOnboarding`, an account that has not
 * finished onboarding (and has no workspace) is sent to /onboarding.
 */
export function AuthGate({ children, redirectToOnboarding = false }: { children: React.ReactNode; redirectToOnboarding?: boolean }) {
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
    if (session === "out") {
      const next = `${pathname}${typeof window !== "undefined" ? window.location.search : ""}`;
      router.replace(`/login?next=${encodeURIComponent(next)}`);
    }
  }, [session, pathname, router]);

  const me = useMe();
  const free = ONBOARDING_FREE.some((p) => pathname.startsWith(p));
  React.useEffect(() => {
    if (redirectToOnboarding && me.data?.needs_onboarding && !free) router.replace("/onboarding");
  }, [redirectToOnboarding, me.data, free, router]);

  if (session !== "in" || me.isLoading) {
    return <div className="grid min-h-dvh place-items-center" aria-busy="true"><Pico size={56} /><span className="sr-only">Loading</span></div>;
  }
  if (me.error) {
    const msg = me.error instanceof ApiError && me.error.status === 401 ? "Your session expired." : "We couldn't reach Aayama.";
    return (
      <main id="main" className="grid min-h-dvh place-items-center text-center">
        <div className="grid gap-2">
          <h1 className="text-lg font-semibold">{msg}</h1>
          <div className="flex justify-center gap-3">
            <button className="underline" onClick={() => me.refetch()}>Try again</button>
            <button className="underline" onClick={() => supabase().auth.signOut()}>Sign in again</button>
          </div>
        </div>
      </main>
    );
  }
  return <>{children}</>;
}
