"use client";
import * as React from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Play, Square } from "lucide-react";
import { Button, Card, Input } from "@aayama/ui";
import { ApiError, newIdempotencyKey, toast, type WorkspaceInfo } from "@aayama/sdk";
import { fmtMinutes, isoDate, wk, worklogsApi } from "./api";
import { TargetPicker, type Target } from "./log-dialog";

interface TimerState { started_at: number; target: Target | null; note: string }

const storageKey = (wsId: string) => `aayama:worklogs:timer:${wsId}`;

function read(wsId: string): TimerState | null {
  try {
    const raw = window.localStorage.getItem(storageKey(wsId));
    return raw ? (JSON.parse(raw) as TimerState) : null;
  } catch {
    return null;
  }
}

function write(wsId: string, s: TimerState | null) {
  try {
    if (s) window.localStorage.setItem(storageKey(wsId), JSON.stringify(s));
    else window.localStorage.removeItem(storageKey(wsId));
  } catch {
    /* storage unavailable (private mode): the timer still works for this tab */
  }
}

function clock(ms: number) {
  const s = Math.max(0, Math.floor(ms / 1000));
  const p = (n: number) => String(n).padStart(2, "0");
  return `${p(Math.floor(s / 3600))}:${p(Math.floor((s % 3600) / 60))}:${p(s % 60)}`;
}

/** Client-side start/stop timer, persisted per workspace in localStorage; stopping creates a worklog. */
export function Timer({ ws }: { ws: WorkspaceInfo }) {
  const qc = useQueryClient();
  const [state, setState] = React.useState<TimerState | null>(null);
  const [draft, setDraft] = React.useState<{ target: Target | null; note: string }>({ target: null, note: "" });
  const [now, setNow] = React.useState(() => Date.now());
  React.useEffect(() => { setState(read(ws.id)); }, [ws.id]);
  React.useEffect(() => {
    if (!state) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [state]);
  // keep several tabs in sync
  React.useEffect(() => {
    const onStorage = (e: StorageEvent) => { if (e.key === storageKey(ws.id)) setState(read(ws.id)); };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, [ws.id]);

  const stop = useMutation({
    mutationFn: async (s: TimerState) => {
      const minutes = Math.min(1440, Math.max(1, Math.round((Date.now() - s.started_at) / 60000)));
      return worklogsApi.create(ws.id, {
        work_date: isoDate(new Date(s.started_at)), minutes, note: s.note,
        task_id: s.target?.type === "task" ? s.target.id : null,
        project_id: s.target?.type === "project" ? s.target.id : null,
      }, newIdempotencyKey());
    },
    onSuccess: (w) => {
      write(ws.id, null);
      setState(null);
      qc.invalidateQueries({ queryKey: wk.all(ws.id) });
      toast.success(`Logged ${fmtMinutes(w.minutes)}${w.task_title ? ` on ${w.task_title}` : ""}`);
    },
    onError: (e) => toast.error(e instanceof ApiError ? `Timer kept running: ${e.message}` : "Couldn't save the time; the timer is still running"),
  });

  const start = () => {
    const s = { started_at: Date.now(), target: draft.target, note: draft.note };
    write(ws.id, s);
    setState(s);
    setNow(Date.now());
  };

  return (
    <Card className="flex flex-wrap items-center gap-3 p-3">
      {state ? (
        <>
          <span className="shrink-0 font-mono text-lg tabular-nums" role="timer" aria-live="off" aria-label="Elapsed time">{clock(now - state.started_at)}</span>
          <span className="min-w-0 flex-1 truncate text-sm text-[var(--muted)]" title={`${state.target?.title ?? "No task"}${state.note ? ` · ${state.note}` : ""}`}>{state.target?.title ?? "No task"}{state.note ? ` · ${state.note}` : ""}</span>
          <Button variant="danger" onClick={() => stop.mutate(state)} loading={stop.isPending}><Square /> Stop &amp; log</Button>
          <Button variant="ghost" size="sm" onClick={() => { if (confirm("Discard this timer without logging?")) { write(ws.id, null); setState(null); } }}>Discard</Button>
        </>
      ) : (
        <>
          <TargetPicker ws={ws} value={draft.target} onChange={(t) => setDraft({ ...draft, target: t })} />
          <label htmlFor="timer-note" className="sr-only">What are you working on?</label>
          <Input id="timer-note" className="h-8 min-w-40 flex-1" placeholder="What are you working on?" value={draft.note} maxLength={2000}
            onChange={(e) => setDraft({ ...draft, note: e.target.value })} />
          <Button onClick={start}><Play /> Start timer</Button>
        </>
      )}
    </Card>
  );
}
