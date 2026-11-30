"use client";
import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Button } from "@aayama/ui";
import { supabase } from "@/lib/supabase";
import { Pico } from "@/sdk/components";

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
    <main id="main" className="mx-auto flex min-h-dvh max-w-3xl flex-col items-center justify-center gap-6 px-6 text-center">
      <Pico size={96} />
      <h1 className="text-4xl font-semibold tracking-tight">One home for every part of your work and life.</h1>
      <p className="max-w-xl text-lg text-[var(--muted)]">
        Create workspaces for home, office and freelance. Pick only the modules you need — tasks, calendar, notes,
        money, invoices and more — and arrange your dashboard your way.
      </p>
      <div className="flex gap-3">
        <Button asChild size="lg"><Link href="/login?mode=signup">Get started</Link></Button>
        <Button asChild size="lg" variant="secondary"><Link href="/join">Join with a code</Link></Button>
      </div>
    </main>
  );
}
