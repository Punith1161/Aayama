"use client";
import * as React from "react";
import { useSearchParams } from "next/navigation";
import { Mail } from "lucide-react";
import { Button, Card, Field, Input } from "@aayama/ui";
import { supabase } from "@/lib/supabase";
import { Pico } from "@/sdk/components";

function safeNext(raw: string | null) {
  return raw && raw.startsWith("/") && !raw.startsWith("//") ? raw : "/today";
}

function LoginForm() {
  const params = useSearchParams();
  const next = safeNext(params.get("next"));
  const [email, setEmail] = React.useState("");
  const [state, setState] = React.useState<"idle" | "sending" | "sent" | "error">("idle");
  const [error, setError] = React.useState<string>();
  const redirectTo = typeof window !== "undefined" ? `${window.location.origin}/auth/callback?next=${encodeURIComponent(next)}` : undefined;

  async function magicLink(e: React.FormEvent) {
    e.preventDefault();
    setState("sending");
    const { error } = await supabase().auth.signInWithOtp({ email, options: { emailRedirectTo: redirectTo } });
    if (error) { setError(error.message); setState("error"); } else setState("sent");
  }

  return (
    <main id="main" className="grid min-h-dvh place-items-center px-4">
      <Card className="w-full max-w-sm p-6">
        <div className="mb-6 flex flex-col items-center gap-2 text-center">
          <Pico size={56} />
          <h1 className="text-xl font-semibold">Sign in to Aayama</h1>
          <p className="text-sm text-[var(--muted)]">No passwords. We'll email you a link.</p>
        </div>
        {state === "sent" ? (
          <p role="status" className="rounded-md bg-[var(--success-soft)] p-3 text-sm text-[var(--success)]">
            Check <strong>{email}</strong> for your sign-in link.
          </p>
        ) : (
          <form onSubmit={magicLink} className="grid gap-3">
            <Field id="email" label="Email" error={state === "error" ? error : undefined}>
              <Input type="email" required autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="you@company.com" />
            </Field>
            <Button type="submit" loading={state === "sending"}><Mail /> Email me a link</Button>
          </form>
        )}
        <div className="my-4 flex items-center gap-3 text-xs text-[var(--muted)]"><span className="h-px flex-1 bg-[var(--border)]" />or<span className="h-px flex-1 bg-[var(--border)]" /></div>
        <Button variant="secondary" className="w-full"
          onClick={() => supabase().auth.signInWithOAuth({ provider: "google", options: { redirectTo } })}>
          <svg viewBox="0 0 24 24" aria-hidden="true"><path fill="#EA4335" d="M12 10.2v3.9h5.5c-.2 1.3-1.6 3.9-5.5 3.9-3.3 0-6-2.7-6-6.1s2.7-6.1 6-6.1c1.9 0 3.1.8 3.8 1.5l2.6-2.5C16.8 3.3 14.6 2.3 12 2.3 6.6 2.3 2.3 6.6 2.3 12s4.3 9.7 9.7 9.7c5.6 0 9.3-3.9 9.3-9.5 0-.6-.1-1.1-.2-1.6H12z"/></svg>
          Continue with Google
        </Button>
      </Card>
    </main>
  );
}

export default function LoginPage() {
  return <React.Suspense><LoginForm /></React.Suspense>;
}
