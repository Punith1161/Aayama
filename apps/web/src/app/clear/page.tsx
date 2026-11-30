"use client";
import * as React from "react";
import { useRouter } from "next/navigation";
import { supabase } from "@/lib/supabase";

/**
 * Wipes this browser's Aayama state (session, cookies, local/session storage, IndexedDB) and
 * returns to the login screen. Used by `./clear.sh` after the database is reset; harmless otherwise.
 */
export default function ClearBrowserData() {
  const router = useRouter();
  const [done, setDone] = React.useState(false);
  React.useEffect(() => {
    (async () => {
      try { await supabase().auth.signOut({ scope: "local" }); } catch { /* not signed in / not configured */ }
      try {
        for (const c of document.cookie.split(";")) {
          const name = c.split("=")[0]?.trim();
          if (name) document.cookie = `${name}=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/`;
        }
      } catch { /* ignore */ }
      try { localStorage.clear(); sessionStorage.clear(); } catch { /* storage blocked */ }
      try {
        const dbs = await indexedDB.databases?.();
        await Promise.all((dbs ?? []).map((d) => d.name && new Promise((r) => { const q = indexedDB.deleteDatabase(d.name!); q.onsuccess = q.onerror = q.onblocked = () => r(null); })));
      } catch { /* ignore */ }
      setDone(true);
      setTimeout(() => router.replace("/login?mode=signup"), 800);
    })();
  }, [router]);
  return (
    <main id="main" className="grid min-h-dvh place-items-center">
      <p role="status" className="text-sm text-[var(--muted)]">{done ? "All clear — taking you to sign up…" : "Clearing this browser's Aayama data…"}</p>
    </main>
  );
}
