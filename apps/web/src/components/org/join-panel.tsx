"use client";
import * as React from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { AlertCircle } from "lucide-react";
import { Button } from "@aayama/ui";
import { ApiError, api } from "@/sdk/api";
import { qk } from "@/sdk/hooks";
import { formatJoinCode, isCompleteJoinCode } from "@/lib/join-code";
import { errorMessage, formatDuration, retryAfterSeconds, useCountdown } from "@/lib/a11y";
import type { JoinPreview, JoinResult } from "@/lib/org-types";
import { JoinCodeInput, JoinPreviewCard } from "./join-widgets";

/**
 * Code → live preview → confirm. Previews only fire for complete codes, because every wrong
 * code counts toward the server's rate limit.
 */
export function JoinPanel({ initialCode = "", onJoined, idPrefix = "join", autoFocus, confirmLabel = "Join organisation" }: {
  initialCode?: string;
  onJoined: (result: JoinResult, preview: JoinPreview) => void;
  idPrefix?: string;
  autoFocus?: boolean;
  confirmLabel?: string;
}) {
  const qc = useQueryClient();
  const [code, setCode] = React.useState(() => formatJoinCode(initialCode));
  const [limited, setLimited] = React.useState<{ seconds: number; at: number } | null>(null);
  const left = useCountdown(limited?.seconds ?? null, limited?.at);
  const blocked = !!limited && left > 0;

  const preview = useMutation({
    mutationFn: (c: string) => api.post<JoinPreview>("/organisations/join/preview", { code: c }),
    onError: (e) => { const s = retryAfterSeconds(e); if (s) setLimited({ seconds: s, at: Date.now() }); },
  });
  const join = useMutation({
    mutationFn: (c: string) => api.post<JoinResult>("/organisations/join", { code: c }),
    onSuccess: async (r) => {
      await qc.invalidateQueries({ queryKey: qk.me });
      if (preview.data) onJoined(r, preview.data);
    },
    onError: (e) => { const s = retryAfterSeconds(e); if (s) setLimited({ seconds: s, at: Date.now() }); },
  });

  const lastPreviewed = React.useRef<string | null>(null);
  const { mutate: runPreview, reset: resetPreview } = preview;
  React.useEffect(() => {
    if (!isCompleteJoinCode(code)) { lastPreviewed.current = null; resetPreview(); return; }
    if (blocked || lastPreviewed.current === code) return;
    lastPreviewed.current = code;
    runPreview(code);
  }, [code, blocked, runPreview, resetPreview]);

  const err = join.error ?? preview.error;
  const rate = err instanceof ApiError && err.status === 429;
  const errorText = rate ? null
    : err instanceof ApiError && err.status === 404 ? err.message || "That code is not valid. Check it with your organisation admin."
    : err instanceof ApiError && err.status === 409 ? err.message
    : err ? errorMessage(err) : null;
  const errId = `${idPrefix}-error`;

  return (
    <form className="grid gap-4" onSubmit={(e) => {
      e.preventDefault();
      if (preview.data && !preview.data.already_member) join.mutate(code);
      else if (isCompleteJoinCode(code) && !blocked) { lastPreviewed.current = code; preview.mutate(code); }
    }}>
      <JoinCodeInput id={`${idPrefix}-code`} value={code} onChange={setCode} autoFocus={autoFocus}
        invalid={!!errorText} describedBy={errorText || blocked ? errId : undefined} />
      <div aria-live="polite" className="grid gap-3">
        {preview.isPending && <p className="text-sm text-[var(--muted)]">Checking code…</p>}
        {blocked && (
          <p id={errId} role="alert" className="flex items-center gap-2 rounded-md bg-[var(--warning-soft)] px-3 py-2 text-sm text-[var(--warning)]">
            <AlertCircle className="size-4 shrink-0" aria-hidden /> Too many attempts. Try again in <span className="font-mono" aria-hidden>{formatDuration(left)}</span>
            <span className="sr-only">{Math.ceil(left / 60)} minutes</span>
          </p>
        )}
        {errorText && !blocked && (
          <p id={errId} role="alert" className="flex items-center gap-2 rounded-md bg-[var(--danger-soft)] px-3 py-2 text-sm text-[var(--danger)]">
            <AlertCircle className="size-4 shrink-0" aria-hidden /> <span className="min-w-0 [overflow-wrap:anywhere]">{errorText}</span>
          </p>
        )}
        {preview.data && <JoinPreviewCard key={code} preview={preview.data} />}
      </div>
      <Button type="submit" loading={join.isPending}
        disabled={blocked || !isCompleteJoinCode(code) || preview.isPending || !!preview.data?.already_member}>
        {preview.data?.requires_approval ? "Request to join" : preview.data ? confirmLabel : "Check code"}
      </Button>
    </form>
  );
}
