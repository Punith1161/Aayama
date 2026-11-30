"use client";
import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Button } from "@aayama/ui";
import { supabase } from "@/lib/supabase";
import { Kiri, KiriFlight } from "@/sdk/components";
import { MotionBackdrop } from "@/components/shell/backdrop";

export default function Home() {
  const router = useRouter();
  const [checked, setChecked] = React.useState(false);
  React.useEffect(() => {
    supabase().auth.getSession().then(({ data }) => {
      if (data.session) router.replace("/today");
      else setChecked(true);
    });
  }, [router]);
  if (!checked) return null;
  return (
    <div className="relative isolate flex min-h-dvh flex-col overflow-x-clip">
      <MotionBackdrop />
      <header className="mx-auto flex w-full max-w-5xl items-center justify-between px-4 py-4 sm:px-6">
        <span className="flex items-center gap-2 text-[15px] font-semibold tracking-[-0.01em]">
          <Kiri size={28} className="-mt-1" />
          Aayama
        </span>
        <Button asChild variant="ghost" size="sm"><Link href="/login">Sign in</Link></Button>
      </header>
      <main id="main" className="mx-auto flex w-full max-w-3xl flex-1 flex-col items-center justify-center gap-6 px-4 pb-16 text-center sm:px-6">
        <KiriFlight size={104} from={{ x: -460, y: -200 }} arc={120} duration={2.1} delay={0.15} />
        <span className="inline-flex animate-slide-up items-center gap-1.5 rounded-full [animation-fill-mode:both] border border-[var(--border)] bg-[var(--surface)] px-3 py-1 text-xs font-medium text-[var(--fg-2)] shadow-[var(--shadow-xs)]">
          <span className="size-1.5 rounded-full bg-[var(--highlight)]" aria-hidden />
          Workspaces for work, money and life
        </span>
        <h1 style={{ animationDelay: "80ms" }} className="animate-slide-up [animation-fill-mode:both] text-balance text-3xl font-semibold tracking-[-0.025em] sm:text-5xl sm:leading-[1.08]">
          One home for every part of your work and life.
        </h1>
        <p style={{ animationDelay: "160ms" }} className="animate-slide-up [animation-fill-mode:both] max-w-xl text-base text-[var(--muted)] sm:text-lg">
          Many apps, one flock.
        </p>
        <div style={{ animationDelay: "240ms" }} className="flex animate-slide-up flex-wrap justify-center gap-3 [animation-fill-mode:both]">
          <Button asChild size="lg"><Link href="/login?mode=signup">Get started</Link></Button>
          <Button asChild size="lg" variant="secondary"><Link href="/join">Join with a code</Link></Button>
        </div>
      </main>
    </div>
  );
}
