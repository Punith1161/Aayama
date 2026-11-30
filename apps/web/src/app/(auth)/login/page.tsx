"use client";
import * as React from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { LogIn, UserPlus } from "lucide-react";
import { Button, Card, Field, Input } from "@aayama/ui";
import { friendlyAuthError } from "@/lib/auth-errors";
import { supabase } from "@/lib/supabase";
import { KiriFlight } from "@/sdk/components";
import { MotionBackdrop } from "@/components/shell/backdrop";

function safeNext(raw: string | null) {
  return raw && raw.startsWith("/") && !raw.startsWith("//") ? raw : "/today";
}

function LoginForm() {
  const router = useRouter();
  const params = useSearchParams();
  const next = safeNext(params.get("next"));
  const [mode, setMode] = React.useState<"signin" | "signup">(params.get("mode") === "signup" ? "signup" : "signin");
  const [name, setName] = React.useState("");
  const [email, setEmail] = React.useState("");
  const [password, setPassword] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string>();
  const [confirmEmail, setConfirmEmail] = React.useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(undefined);
    if (mode === "signup" && password.length < 8) return setError("Choose a password with at least 8 characters.");
    setBusy(true);
    const auth = supabase().auth;
    if (mode === "signin") {
      const { error } = await auth.signInWithPassword({ email: email.trim(), password });
      setBusy(false);
      if (error) return setError(friendlyAuthError(error.message, mode));
      return router.replace(next);
    }
    const { data, error } = await auth.signUp({
      email: email.trim(), password,
      options: { data: name.trim() ? { full_name: name.trim() } : undefined },
    });
    setBusy(false);
    if (error) return setError(friendlyAuthError(error.message, mode));
    if (data.session) return router.replace(next);   // confirmations off: signed in immediately
    setConfirmEmail(true);                            // confirmations on in Supabase: one email to confirm
  }

  function google() {
    const redirectTo = `${window.location.origin}/auth/callback?next=${encodeURIComponent(next)}`;
    supabase().auth.signInWithOAuth({ provider: "google", options: { redirectTo } });
  }

  const signup = mode === "signup";
  return (
    <main id="main" className="relative isolate grid min-h-dvh place-items-center overflow-x-clip px-4 py-10">
      <MotionBackdrop />
      <Card className="animate-pop-in w-full max-w-sm p-6 shadow-[var(--shadow-md)] sm:p-7">
        <div className="mb-5 flex flex-col items-center gap-2 text-center">
          <KiriFlight size={60} from={{ x: -280, y: -150 }} arc={90} duration={1.8} delay={0.2}
            restMood={confirmEmail ? "success" : busy ? "thinking" : "happy"} />
          <h1 className="text-xl font-semibold tracking-[-0.018em] outline-none" tabIndex={-1}>{signup ? "Create your account" : "Welcome back"}</h1>
          <p className="text-sm text-[var(--muted)]">
            {signup ? "Takes about 10 seconds. Name and email — that's it." : "Sign in with your email and password."}
          </p>
        </div>

        {confirmEmail ? (
          <p role="status" className="rounded-[var(--radius-md)] border border-[color-mix(in_srgb,var(--success)_25%,transparent)] bg-[var(--success-soft)] p-3 text-sm text-[var(--success)]">
            Almost there — we sent a confirmation link to <strong>{email}</strong>. Click it, then come back and sign in.
          </p>
        ) : (
          <form onSubmit={submit} className="grid gap-3" noValidate={false}>
            {signup && (
              <Field id="name" label="Your name">
                <Input autoComplete="name" value={name} onChange={(e) => setName(e.target.value)} placeholder="Priya Sharma" maxLength={80} />
              </Field>
            )}
            <Field id="email" label="Email">
              <Input type="email" required autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="you@company.com" />
            </Field>
            <Field id="password" label="Password" hint={signup ? "At least 8 characters." : undefined} error={error}>
              <Input type="password" required minLength={signup ? 8 : undefined} autoComplete={signup ? "new-password" : "current-password"}
                value={password} onChange={(e) => setPassword(e.target.value)} />
            </Field>
            <Button type="submit" loading={busy} className="mt-1">{signup ? <><UserPlus /> Create account</> : <><LogIn /> Sign in</>}</Button>
          </form>
        )}

        {!confirmEmail && (
          <p className="mt-3 text-center text-sm text-[var(--muted)]">
            {signup ? "Already have an account?" : "New to Aayama?"}{" "}
            <button type="button" className="rounded-[var(--radius-sm)] font-medium text-[var(--accent)] underline-offset-4 hover:text-[var(--accent-hover)] hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]"
              onClick={() => { setMode(signup ? "signin" : "signup"); setError(undefined); }}>
              {signup ? "Sign in" : "Create an account"}
            </button>
          </p>
        )}

        <div className="my-4 flex items-center gap-3 text-xs text-[var(--muted)]"><span className="h-px flex-1 bg-[var(--border)]" />or<span className="h-px flex-1 bg-[var(--border)]" /></div>
        <Button variant="secondary" className="w-full" onClick={google}>
          <svg viewBox="0 0 24 24" aria-hidden="true"><path fill="#EA4335" d="M12 10.2v3.9h5.5c-.2 1.3-1.6 3.9-5.5 3.9-3.3 0-6-2.7-6-6.1s2.7-6.1 6-6.1c1.9 0 3.1.8 3.8 1.5l2.6-2.5C16.8 3.3 14.6 2.3 12 2.3 6.6 2.3 2.3 6.6 2.3 12s4.3 9.7 9.7 9.7c5.6 0 9.3-3.9 9.3-9.5 0-.6-.1-1.1-.2-1.6H12z"/></svg>
          Continue with Google
        </Button>
        <p className="mt-4 text-center text-xs text-[var(--muted)]">Invited to an organisation? Create an account with the email you were invited at — the invitation will be waiting for you.</p>
      </Card>
    </main>
  );
}

export default function LoginPage() {
  return <React.Suspense><LoginForm /></React.Suspense>;
}
