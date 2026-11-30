"use client";
/* Full-page error screen used by not-found.tsx, error.tsx and the /error/[code] route. Copy comes from the
 * single HTTP_ERRORS table in ./errors; Kiri sets the mood (falls back to a plain code when Kiri is off). */
import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowLeft, Home, LogIn, RefreshCw, RotateCw } from "lucide-react";
import { Button, cn } from "@aayama/ui";
import { Kiri } from "./components";
import { DEFAULT_UPLOAD_LIMIT_BYTES, formatBytes, httpErrorInfo, safeReturnTo, signInHref, type ErrorAction } from "./errors";
import { useUi } from "./ui-store";

export interface ErrorPageProps {
  status: number;
  title?: string;
  description?: string;
  /** Field messages (422) or other specifics, rendered as a list. */
  details?: string[];
  /** Next.js error digest or API request id, shown small for support. */
  reference?: string | null;
  /** "Try again": re-render the segment (error.tsx reset) or, by default, reload / go to `returnTo`. */
  reset?: () => void;
  /** Where "Try again" / "Sign in again" should lead back to. Defaults to the current URL. */
  returnTo?: string | null;
  retryAfter?: number | null;
  /** 413: the size limit to mention. */
  limitBytes?: number | null;
  /** Inside the app shell (which already renders <main>) instead of a whole screen. */
  embedded?: boolean;
}

const HOME = "/today";

function useCountdown(seconds: number | null | undefined) {
  const [left, setLeft] = React.useState(seconds ?? 0);
  React.useEffect(() => {
    if (!seconds) return;
    const started = Date.now();
    setLeft(seconds);
    const id = window.setInterval(() => {
      const remaining = Math.max(0, seconds - Math.floor((Date.now() - started) / 1000));
      setLeft(remaining);
      if (remaining === 0) window.clearInterval(id);
    }, 1000);
    return () => window.clearInterval(id);
  }, [seconds]);
  return left;
}

export function ErrorPage({ status, title, description, details, reference, reset, returnTo, retryAfter, limitBytes, embedded }: ErrorPageProps) {
  const router = useRouter();
  const kiri = useUi((s) => s.kiriEnabled);
  const info = httpErrorInfo(status);
  const primaryRef = React.useRef<HTMLElement | null>(null);
  const wait = useCountdown(status === 429 || status === 503 ? (retryAfter ?? (status === 429 ? 60 : null)) : null);
  const [here, setHere] = React.useState<string | null>(null);
  React.useEffect(() => {
    const path = window.location.pathname + window.location.search;
    setHere(path.startsWith("/error/") ? null : path);
    document.title = `${info.label} · Aayama`;
  }, [info.label]);
  React.useEffect(() => { primaryRef.current?.focus(); }, []);

  const back = safeReturnTo(returnTo ?? here, HOME);
  let body = description ?? info.description;
  if (status === 413 && !description) {
    body = `The file or request is larger than the ${formatBytes(limitBytes ?? DEFAULT_UPLOAD_LIMIT_BYTES)} limit. Try a smaller file, or compress it first.`;
  }
  if (status === 429 && !description) {
    body = wait > 0 ? `You've made a lot of requests in a short time. You can try again in ${wait} seconds.` : "You can try again now.";
  }

  const retry = () => {
    if (reset) return reset();
    if (returnTo) return router.replace(safeReturnTo(returnTo, HOME));
    window.location.reload();
  };
  const goBack = () => (window.history.length > 1 ? router.back() : router.push(HOME));

  const buttons = info.actions.filter((a) => a !== "contact").map((action: ErrorAction, i) => {
    const primary = i === 0;
    const variant = primary ? "primary" : "secondary";
    const ref = primary ? (el: HTMLElement | null) => { primaryRef.current = el; } : undefined;
    switch (action) {
      case "retry":
      case "wait":
        return (
          <Button key={action} ref={ref} variant={variant} onClick={retry} disabled={wait > 0}>
            <RotateCw aria-hidden /> {wait > 0 ? `Try again in ${wait}s` : "Try again"}
          </Button>
        );
      case "reload":
        return <Button key={action} ref={ref} variant={variant} onClick={reset ?? (() => window.location.reload())}><RefreshCw aria-hidden /> Reload</Button>;
      case "sign-in":
        return (
          <Button key={action} asChild variant={variant}>
            <Link ref={ref} href={signInHref(back)}><LogIn aria-hidden /> Sign in again</Link>
          </Button>
        );
      case "back":
        return <Button key={action} ref={ref} variant={variant} onClick={goBack}><ArrowLeft aria-hidden /> Go back</Button>;
      case "home":
        return (
          <Button key={action} asChild variant={variant}>
            <Link ref={ref} href={HOME}><Home aria-hidden /> Go to dashboard</Link>
          </Button>
        );
      default:
        return null;
    }
  });
  const showContact = info.actions.includes("contact");

  const Wrapper = embedded ? "section" : "main";
  return (
    <Wrapper id={embedded ? undefined : "main"} aria-labelledby="error-title"
      className={cn("flex flex-col items-center justify-center px-4 text-center", embedded ? "min-h-[60dvh] py-10" : "min-h-dvh py-16")}>
      <div className="grid w-full max-w-md animate-slide-up justify-items-center gap-5 [animation-fill-mode:both]">
        <div className="relative grid place-items-center" aria-hidden="true">
          <span className="select-none text-[88px] font-semibold leading-none tracking-[-0.04em] text-[var(--surface-3)] sm:text-[120px]">
            {status || "—"}
          </span>
          {kiri && <span className="kiri-hover-lift absolute inset-0 grid place-items-center"><Kiri size={104} mood={info.mood} /></span>}
        </div>
        <p className="inline-flex items-center gap-1.5 rounded-full border border-[var(--border)] bg-[var(--surface)] px-3 py-1 text-xs font-medium text-[var(--fg-2)] shadow-[var(--shadow-xs)]">
          <span className="size-1.5 rounded-full bg-[var(--highlight)]" aria-hidden />
          {status ? `Error ${status}` : "Connection"} · {info.label}
        </p>
        <div className="grid gap-2">
          <h1 id="error-title" className="text-balance text-2xl font-semibold tracking-[-0.02em] text-[var(--fg)] sm:text-3xl">{title ?? info.title}</h1>
          <p className="text-pretty text-[15px] text-[var(--muted)]" aria-live={status === 429 ? "polite" : undefined}>{body}</p>
        </div>
        {!!details?.length && (
          <ul className="w-full list-disc rounded-[var(--radius-md)] border border-[var(--border)] bg-[var(--surface)] py-3 pl-8 pr-4 text-left text-sm text-[var(--fg-2)]">
            {details.map((d) => <li key={d}>{d}</li>)}
          </ul>
        )}
        <div className="flex flex-wrap items-center justify-center gap-2">{buttons}</div>
        {showContact && (
          <p className="text-sm text-[var(--muted)]">If this keeps happening, contact your workspace admin{reference ? " and mention the reference below" : ""}.</p>
        )}
        {reference && (
          <p className="font-mono text-[11px] text-[var(--muted)]">Reference: <span className="select-all">{reference}</span></p>
        )}
      </div>
    </Wrapper>
  );
}
