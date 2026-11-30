"use client";
import * as React from "react";
import { ApiError } from "@/sdk/api";

/** Client pages set their own title (§10: every route has a title). */
export function useDocumentTitle(title: string | null | undefined) {
  React.useEffect(() => {
    if (title) document.title = `${title} · Aayama`;
  }, [title]);
}

/** Focus a heading when `key` changes (route/step changes), so screen readers land in the right place. */
export function useFocusOnChange<T extends HTMLElement>(key: unknown) {
  const ref = React.useRef<T>(null);
  React.useEffect(() => {
    ref.current?.focus({ preventScroll: false });
  }, [key]);
  return ref;
}

/** A polite live region: `const [msg, announce] = useAnnouncer(); <LiveRegion message={msg} />`. */
export function useAnnouncer() {
  const [message, setMessage] = React.useState("");
  const announce = React.useCallback((m: string) => {
    // Clear first so repeating the same message is announced again.
    setMessage("");
    requestAnimationFrame(() => setMessage(m));
  }, []);
  return [message, announce] as const;
}

export function LiveRegion({ message, assertive }: { message: string; assertive?: boolean }) {
  return <div className="sr-only" role={assertive ? "alert" : "status"} aria-live={assertive ? "assertive" : "polite"} aria-atomic="true">{message}</div>;
}

/** Seconds to wait from a 429 problem (`retry_after`), else null. */
export function retryAfterSeconds(err: unknown): number | null {
  if (!(err instanceof ApiError) || err.status !== 429) return null;
  const v = Number(err.problem.retry_after);
  return Number.isFinite(v) && v > 0 ? Math.ceil(v) : 60;
}

/** Counts down from `seconds` to 0 once per second; restart by passing a new `seed`. */
export function useCountdown(seconds: number | null, seed?: unknown) {
  const [left, setLeft] = React.useState(seconds ?? 0);
  React.useEffect(() => {
    setLeft(seconds ?? 0);
    if (!seconds) return;
    const started = Date.now();
    const id = window.setInterval(() => {
      const remaining = Math.max(0, seconds - Math.floor((Date.now() - started) / 1000));
      setLeft(remaining);
      if (remaining === 0) window.clearInterval(id);
    }, 1000);
    return () => window.clearInterval(id);
  }, [seconds, seed]);
  return left;
}

export function formatDuration(totalSeconds: number) {
  const m = Math.floor(totalSeconds / 60);
  const s = totalSeconds % 60;
  return m ? `${m}:${String(s).padStart(2, "0")}` : `${s}s`;
}

/** Focus the page's main heading (PageHeader renders `h1[tabindex=-1]`) when `key` changes. */
export function useFocusMainHeading(key: unknown, ready = true) {
  React.useEffect(() => {
    if (!ready) return;
    const h = document.querySelector<HTMLElement>("#main h1");
    if (h) { if (!h.hasAttribute("tabindex")) h.setAttribute("tabindex", "-1"); h.focus({ preventScroll: true }); }
  }, [key, ready]);
}

export function errorMessage(err: unknown, fallback = "Something went wrong. Please try again.") {
  return err instanceof ApiError ? err.message : fallback;
}
