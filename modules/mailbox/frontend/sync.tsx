"use client";
import * as React from "react";
import Link from "next/link";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { formatDistanceToNow } from "date-fns";
import { AlertTriangle, CheckCircle2, Plug, RefreshCw, Settings2 } from "lucide-react";
import { Badge, Button, Checkbox, Dialog, DialogContent, DialogFooter, Field, NativeSelect, Switch, cn } from "@aayama/ui";
import { ApiError, ErrorState, LoadingRows, toast, type WorkspaceInfo } from "@aayama/sdk";
import { mailApi, type SyncAccount, type SyncProvider } from "./api";

const errMsg = (e: unknown, fallback: string) => (e instanceof ApiError ? e.message : fallback);
const key = (ws: WorkspaceInfo, ...rest: unknown[]) => ["workspace", ws.id, "mailbox", ...rest];
const LOOKBACK = [7, 14, 30, 90, 180, 365];
const connectivityHref = (ws: WorkspaceInfo) => `/w/${ws.slug}/settings/connectivity`;

export function useSyncAccounts(ws: WorkspaceInfo) {
  return useQuery({ queryKey: key(ws, "sync"), queryFn: () => mailApi.syncAccounts(ws.id), staleTime: 30_000 });
}

/** "Sync now" with a progress toast; refreshes the mailbox when done. */
export function useRunSync(ws: WorkspaceInfo) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (provider: SyncProvider) => mailApi.runSync(ws.id, provider),
    onMutate: (provider) => ({ toastId: toast.loading(`Syncing ${provider === "gmail" ? "Gmail" : "Hostinger Mail"}…`) }),
    onSuccess: (r, _p, ctx) => {
      if (r.ok) toast.success(`${r.account.name}: ${r.message}`, { id: ctx?.toastId });
      else toast.error(`${r.account.name}: ${r.message}`, { id: ctx?.toastId });
    },
    onError: (e, _p, ctx) => toast.error(errMsg(e, "Couldn't sync"), { id: ctx?.toastId }),
    onSettled: () => qc.invalidateQueries({ queryKey: key(ws) }),
  });
}

function LastSync({ a }: { a: SyncAccount }) {
  const s = a.sync;
  if (!s) return null;
  if (!s.enabled) return <span className="text-xs text-[var(--muted)]">Sync paused</span>;
  if (!s.last_synced_at) return <span className="text-xs text-[var(--muted)]">Not synced yet</span>;
  return (
    <span className={cn("inline-flex min-w-0 items-center gap-1 text-xs [&>svg]:shrink-0", s.last_status === "error" ? "text-[var(--danger)]" : "text-[var(--muted)]")}>
      {s.last_status === "error" ? <AlertTriangle className="size-3" aria-hidden /> : <CheckCircle2 className="size-3" aria-hidden />}
      Synced <time dateTime={s.last_synced_at}>{formatDistanceToNow(new Date(s.last_synced_at), { addSuffix: true })}</time>
    </span>
  );
}

/** Compact panel for the mailbox sidebar (desktop). */
export function MailAccountsPanel({ ws, onManage }: { ws: WorkspaceInfo; onManage: () => void }) {
  const q = useSyncAccounts(ws);
  const run = useRunSync(ws);
  const connected = (q.data ?? []).filter((a) => a.connected);
  return (
    <section aria-labelledby="mb-accounts-h" className="mt-4 hidden rounded-md border border-[var(--border)] p-2 text-xs lg:block">
      <div className="mb-1 flex items-center justify-between gap-1">
        <h2 id="mb-accounts-h" className="text-xs font-semibold uppercase tracking-wide text-[var(--muted)]">Mail accounts</h2>
        <Button variant="ghost" size="icon-sm" aria-label="Manage mail accounts" onClick={onManage}><Settings2 /></Button>
      </div>
      {q.isLoading ? <LoadingRows rows={2} /> : q.error ? (
        <p className="text-[var(--danger)]">Couldn't load accounts. <button type="button" className="underline" onClick={() => q.refetch()}>Retry</button></p>
      ) : connected.length === 0 ? (
        <p className="text-[var(--muted)]">Connect Gmail or Hostinger Mail in <Link className="underline" href={connectivityHref(ws)}>Settings → Connectivity</Link> to sync mail here.</p>
      ) : (
        <ul className="grid gap-2">
          {connected.map((a) => (
            <li key={a.provider} className="grid gap-0.5">
              <span className="flex items-center gap-1">
                <span className="min-w-0 flex-1 truncate font-medium" title={a.account_email ?? undefined}>{a.name}</span>
                {a.sync?.enabled && a.can_manage && (
                  <Button variant="ghost" size="icon-sm" aria-label={`Sync ${a.name} now`} disabled={run.isPending}
                    onClick={() => run.mutate(a.provider)}>
                    <RefreshCw className={cn(run.isPending && run.variables === a.provider && "animate-spin motion-reduce:animate-none")} />
                  </Button>
                )}
              </span>
              {a.sync ? <LastSync a={a} /> : (
                a.can_manage ? <button type="button" className="w-fit text-left text-[var(--accent-strong)] underline" onClick={onManage}>Turn on sync</button>
                  : <span className="text-[var(--muted)]">Not synced</span>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function FolderPicker({ ws, a, onDone }: { ws: WorkspaceInfo; a: SyncAccount; onDone: () => void }) {
  const qc = useQueryClient();
  const folders = useQuery({ queryKey: key(ws, "sync-folders", a.provider), queryFn: () => mailApi.syncFolders(ws.id, a.provider), retry: false });
  const [chosen, setChosen] = React.useState<string[]>(a.sync?.folders ?? []);
  const [lookback, setLookback] = React.useState(a.sync?.lookback_days ?? 30);
  const save = useMutation({
    mutationFn: () => mailApi.configureSync(ws.id, a.provider, { enabled: true, folders: chosen, lookback_days: lookback }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: key(ws, "sync") }); toast.success(`${a.name} sync saved`); onDone(); },
    onError: (e) => toast.error(errMsg(e, "Couldn't save sync settings")),
  });
  const label = a.provider === "gmail" ? "labels" : "folders";
  const toggle = (name: string, on: boolean) => setChosen((c) => (on ? [...c, name] : c.filter((x) => x !== name)));
  const others = (folders.data ?? []).filter((f) => f.name.toUpperCase() !== "INBOX");
  return (
    <form className="grid gap-3 rounded-md bg-[var(--surface-2)] p-3" onSubmit={(e) => { e.preventDefault(); save.mutate(); }}>
      <fieldset className="grid gap-1.5">
        <legend className="mb-1 text-sm font-medium">Which {label} to sync</legend>
        <p className="text-xs text-[var(--muted)]">Inbox is always synced. Add the {label} where you keep client mail, then add “Folder” rules to file them into projects.</p>
        {folders.isLoading ? <LoadingRows rows={3} /> : folders.error ? <ErrorState error={folders.error} retry={folders.refetch} /> : (
          <ul className="grid max-h-56 gap-1 overflow-y-auto sm:grid-cols-2">
            <li className="flex items-center gap-2 text-sm"><Checkbox checked disabled aria-label="Inbox (always synced)" /> Inbox</li>
            {others.map((f) => {
              const id = `mb-f-${a.provider}-${f.name}`;
              return (
                <li key={f.name} className="flex min-w-0 items-center gap-2 text-sm">
                  <Checkbox id={id} checked={chosen.includes(f.name)} onCheckedChange={(v) => toggle(f.name, v === true)} />
                  <label htmlFor={id} className="min-w-0 truncate" title={f.name}>{f.name}</label>
                </li>
              );
            })}
            {others.length === 0 && <li className="text-xs text-[var(--muted)]">No other {label} found.</li>}
          </ul>
        )}
      </fieldset>
      <Field id={`mb-lookback-${a.provider}`} label="First sync reaches back" hint="Later syncs only fetch new mail">
        <NativeSelect value={lookback} onChange={(e) => setLookback(Number(e.target.value))}>
          {LOOKBACK.map((d) => <option key={d} value={d}>{d} days</option>)}
        </NativeSelect>
      </Field>
      <div className="flex flex-wrap justify-end gap-2">
        <Button type="button" variant="ghost" onClick={onDone}>Cancel</Button>
        <Button type="submit" loading={save.isPending} disabled={folders.isLoading}>{a.sync ? "Save" : "Turn on sync"}</Button>
      </div>
    </form>
  );
}

function AccountCard({ ws, a }: { ws: WorkspaceInfo; a: SyncAccount }) {
  const qc = useQueryClient();
  const run = useRunSync(ws);
  const [editing, setEditing] = React.useState(false);
  const s = a.sync;
  const refresh = () => qc.invalidateQueries({ queryKey: key(ws, "sync") });
  const toggle = useMutation({
    mutationFn: (enabled: boolean) => mailApi.configureSync(ws.id, a.provider, { enabled, folders: s?.folders ?? [], lookback_days: s?.lookback_days ?? 30 }),
    onSuccess: (r) => { refresh(); toast.success(r.sync?.enabled ? `${a.name} sync resumed` : `${a.name} sync paused`); },
    onError: (e) => toast.error(errMsg(e, "Couldn't change sync")),
  });
  const remove = useMutation({
    mutationFn: () => mailApi.removeSync(ws.id, a.provider),
    onSuccess: () => { refresh(); toast.success(`Stopped syncing ${a.name}. Synced messages stay in the mailbox.`); },
    onError: (e) => toast.error(errMsg(e, "Couldn't stop sync")),
  });
  return (
    <li className="grid gap-3 rounded-md border border-[var(--border)] p-3">
      <div className="flex flex-wrap items-start gap-2">
        <div className="grid min-w-0 flex-1 gap-0.5">
          <span className="flex flex-wrap items-center gap-2 font-medium">
            {a.name}
            {!a.connected ? <Badge>Not connected</Badge> : a.connection_status === "error" ? <Badge tone="danger">Connection error</Badge> : <Badge tone="success">Connected</Badge>}
          </span>
          {a.account_email && <span className="truncate text-sm text-[var(--muted)]" title={a.account_email}>{a.account_email}</span>}
        </div>
        {a.connected && s && a.can_manage && (
          <label className="flex items-center gap-2 text-sm">
            <Switch checked={s.enabled} disabled={toggle.isPending || !s.is_mine} onCheckedChange={(v) => toggle.mutate(v)} aria-label={`Sync ${a.name}`} />
            Sync
          </label>
        )}
      </div>

      {!a.connected ? (
        <p className="text-sm text-[var(--muted)]">Connect it in <Link className="underline" href={connectivityHref(ws)}>Settings → Connectivity</Link> first.</p>
      ) : !s ? (
        editing ? <FolderPicker ws={ws} a={a} onDone={() => setEditing(false)} /> : a.can_manage ? (
          <div className="flex flex-wrap items-center gap-2">
            <p className="min-w-0 flex-1 basis-60 text-sm text-[var(--muted)]">Bring this account's mail into your mailbox. Synced mail is private to you until a rule or you file it into a project.</p>
            <Button onClick={() => setEditing(true)}><Plug /> Set up sync</Button>
          </div>
        ) : <p className="text-sm text-[var(--muted)]">A workspace manager can turn on sync for this account.</p>
      ) : (
        <>
          <dl className="grid gap-1 text-sm sm:grid-cols-[8rem_minmax(0,1fr)]">
            <dt className="text-[var(--muted)]">Into the mailbox of</dt><dd>{s.is_mine ? "You" : (s.owner_name ?? "Another member")}</dd>
            <dt className="text-[var(--muted)]">{a.provider === "gmail" ? "Labels" : "Folders"}</dt>
            <dd className="flex min-w-0 flex-wrap gap-1"><Badge>Inbox</Badge>{s.folders.map((f) => <Badge key={f}>{f}</Badge>)}</dd>
            <dt className="text-[var(--muted)]">Last sync</dt>
            <dd><LastSync a={a} />{s.last_synced_at && s.last_status === "ok" ? <span className="text-xs text-[var(--muted)]"> · {s.last_count} new</span> : null}</dd>
          </dl>
          {s.last_status === "error" && s.last_error && (
            <p role="alert" className="rounded-md bg-[var(--danger-soft)] p-2 text-sm text-[var(--danger)] [overflow-wrap:anywhere]">{s.last_error}</p>
          )}
          {editing ? <FolderPicker ws={ws} a={a} onDone={() => setEditing(false)} /> : a.can_manage && (
            <div className="flex flex-wrap gap-2">
              <Button onClick={() => run.mutate(a.provider)} loading={run.isPending} disabled={!s.enabled}><RefreshCw /> Sync now</Button>
              <Button variant="secondary" onClick={() => setEditing(true)}>Choose {a.provider === "gmail" ? "labels" : "folders"}</Button>
              <Button variant="ghost" className="text-[var(--danger)]" loading={remove.isPending}
                onClick={() => confirm(`Stop syncing ${a.name}? Messages already synced stay.`) && remove.mutate()}>Stop syncing</Button>
            </div>
          )}
        </>
      )}
    </li>
  );
}

export function MailAccountsDialog({ ws, open, onOpenChange }: { ws: WorkspaceInfo; open: boolean; onOpenChange: (o: boolean) => void }) {
  const q = useSyncAccounts(ws);
  const anyConnected = (q.data ?? []).some((a) => a.connected);
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent wide title="Mail accounts" description="Sync new mail from accounts connected to this workspace. New mail is checked about every 10 minutes.">
        {q.isLoading ? <LoadingRows rows={3} /> : q.error ? <ErrorState error={q.error} retry={q.refetch} /> : (
          <div className="grid gap-3">
            {!anyConnected && (
              <p className="rounded-md border border-dashed border-[var(--border)] p-3 text-sm">
                No mail account is connected yet. Connect Gmail or Hostinger Mail in{" "}
                <Link className="font-medium underline" href={connectivityHref(ws)}>Settings → Connectivity</Link>, then come back to turn on sync.
              </p>
            )}
            <ul className="grid gap-3">{(q.data ?? []).map((a) => <AccountCard key={a.provider} ws={ws} a={a} />)}</ul>
          </div>
        )}
        <DialogFooter><Button variant="secondary" onClick={() => onOpenChange(false)}>Done</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
