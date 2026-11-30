"use client";
import * as React from "react";
import Link from "next/link";
import { useParams, useSearchParams } from "next/navigation";
import { motion, useReducedMotion } from "framer-motion";
import { ArrowRight, Clock } from "lucide-react";
import { Button, Card } from "@aayama/ui";
import { AppShell } from "@/components/shell/app-shell";
import { JoinPanel } from "@/components/org/join-panel";
import { Kiri, RoleChip } from "@/sdk/components";
import { useUi } from "@/sdk/ui-store";
import { LiveRegion, useAnnouncer, useDocumentTitle, useFocusOnChange } from "@/lib/a11y";
import type { JoinPreview, JoinResult } from "@/lib/org-types";

function JoinSuccess({ result, preview }: { result: JoinResult; preview: JoinPreview }) {
  const reduce = useReducedMotion();
  const kiri = useUi((s) => s.kiriEnabled);
  const ref = useFocusOnChange<HTMLHeadingElement>(result.status);
  const pending = result.status === "pending";
  return (
    <Card className="grid justify-items-center gap-4 p-6 text-center">
      {kiri && (
        <motion.div initial={reduce ? { opacity: 0 } : { scale: 0.6, rotate: -12, opacity: 0 }}
          animate={reduce ? { opacity: 1 } : { scale: 1, rotate: 0, opacity: 1 }}
          transition={reduce ? { duration: 0.15 } : { type: "spring", stiffness: 260, damping: 14 }}>
          <Kiri size={96} mood={pending ? "waiting" : "high-five"} />
        </motion.div>
      )}
      {pending ? (
        <>
          <h1 ref={ref} tabIndex={-1} className="text-xl font-semibold outline-none">Request sent</h1>
          <p className="flex items-center gap-2 text-sm text-[var(--muted)]"><Clock className="size-4" aria-hidden />
            An admin of {result.organisation.name} will approve it. We'll notify you when they do.</p>
          <Button asChild variant="secondary"><Link href="/today">Back to My Day</Link></Button>
        </>
      ) : (
        <>
          <h1 ref={ref} tabIndex={-1} className="text-xl font-semibold outline-none [overflow-wrap:anywhere]">Welcome to {result.organisation.name}!</h1>
          <p className="flex flex-wrap items-center justify-center gap-2 text-sm text-[var(--muted)]">You joined as <RoleChip role={result.role ?? preview.role} /></p>
          {preview.workspaces.length > 0 ? (
            <nav aria-label="Your new workspaces" className="grid w-full max-w-sm gap-2">
              {preview.workspaces.map((w) => (
                <Link key={w.id} href={`/w/${w.slug}`}
                  className="flex min-w-0 items-center justify-between gap-2 rounded-md border border-[var(--border)] px-3 py-2 text-left text-sm hover:bg-[var(--surface-2)]">
                  <span className="min-w-0 truncate" title={w.name}>{w.name}</span> <ArrowRight className="size-4 shrink-0" aria-hidden />
                </Link>
              ))}
            </nav>
          ) : <p className="text-sm">No workspaces yet — an admin will add you to the right ones.</p>}
          <Button asChild variant="secondary"><Link href={`/o/${result.organisation.slug}`}>Open organisation</Link></Button>
        </>
      )}
    </Card>
  );
}

function JoinInner() {
  const params = useParams<{ code?: string[] }>();
  const search = useSearchParams();
  const initial = params.code?.[0] ? decodeURIComponent(params.code[0]) : search.get("code") ?? "";
  const [done, setDone] = React.useState<{ result: JoinResult; preview: JoinPreview } | null>(null);
  const [msg, announce] = useAnnouncer();
  const headingRef = useFocusOnChange<HTMLHeadingElement>("join");
  useDocumentTitle(done ? (done.result.status === "pending" ? "Request sent" : `Joined ${done.result.organisation.name}`) : "Join an organisation");

  return (
    <div className="mx-auto grid w-full max-w-lg gap-6">
      <LiveRegion message={msg} />
      {done ? <JoinSuccess {...done} /> : (
        <>
          <header className="grid gap-1">
            <h1 ref={headingRef} tabIndex={-1} className="text-xl font-semibold tracking-tight outline-none">Join an organisation</h1>
            <p className="text-sm text-[var(--muted)]">Paste the code your admin shared. You'll see what you get before you confirm.</p>
          </header>
          <Card className="p-4 sm:p-6">
            <JoinPanel initialCode={initial} autoFocus={!initial}
              onJoined={(result, preview) => {
                setDone({ result, preview });
                announce(result.status === "pending" ? "Request sent. An admin will approve it." : `You joined ${result.organisation.name}.`);
              }} />
          </Card>
        </>
      )}
    </div>
  );
}

export default function JoinPage() {
  return (
    <AppShell workspace={null}>
      <React.Suspense fallback={null}><JoinInner /></React.Suspense>
    </AppShell>
  );
}
