"use client";
import * as React from "react";
import { usePathname, useRouter } from "next/navigation";
import { useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/lib/supabase";
import { useMe } from "@/sdk/hooks";
import { ApiError } from "@/sdk/api";
import { Kiri } from "@/sdk/components";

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
    return <div className="grid min-h-dvh place-items-center" aria-busy="true"><div className="flex flex-col items-center gap-3 animate-fade-in"><Kiri size={56} /><span className="h-1 w-16 overflow-hidden rounded-full bg-[var(--surface-3)]" aria-hidden><span className="block h-full w-1/2 rounded-full bg-[var(--accent)] motion-safe:animate-pulse" /></span></div><span className="sr-only">Loading</span></div>;
  }
  if (me.error) {
    const msg = me.error instanceof ApiError && me.error.status === 401 ? "Your session expired." : "We couldn't reach Aayama.";
    return (
      <main id="main" className="grid min-h-dvh place-items-center px-4 text-center">
        <div className="grid justify-items-center gap-3">
          <Kiri size={56} mood="waiting" />
          <h1 className="text-lg font-semibold">{msg}</h1>
          <div className="flex justify-center gap-4 text-sm">
            <button className="font-medium text-[var(--accent)] underline-offset-4 hover:underline" onClick={() => me.refetch()}>Try again</button>
            <button className="font-medium text-[var(--fg-2)] underline-offset-4 hover:underline" onClick={() => supabase().auth.signOut()}>Sign in again</button>
          </div>
        </div>
      </main>
    );
  }
  return <>{children}</>;
}
