"use client";
import * as React from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { formatDistanceToNow } from "date-fns";
import { AlertTriangle, CheckCircle2, Cloud, Inbox, Link2, Mail, PlugZap, RefreshCw, ServerCog, Unplug } from "lucide-react";
import { Badge, Button, Card, Dialog, DialogContent, DialogFooter, Field, Input, type BadgeTone } from "@aayama/ui";
import { ApiError, api } from "@/sdk/api";
import { ErrorState, LoadingRows, KiriEmpty } from "@/sdk/components";
import { usePermission, useRequiredWorkspace } from "@/sdk/hooks";

interface Connection {
  status: "connected" | "error";
  account_email: string | null;
  account_name: string | null;
  scopes: string[];
  last_verified_at: string | null;
  last_error: string | null;
  connected_by_name: string | null;
  connected_at: string;
  details: Record<string, string | number | null>;
}
interface Provider {
  key: string;
  name: string;
  description: string;
  icon: string;
  auth: "oauth" | "credentials";
  capabilities: string[];
  configured: boolean;
  missing_env: string[];
  connection: Connection | null;
}

const ICON: Record<string, React.ComponentType<{ className?: string; "aria-hidden"?: boolean }>> = { mail: Mail, inbox: Inbox, cloud: Cloud };
const CAPABILITY: Record<string, string> = { "mail.read": "Read mail", "mail.send": "Send mail", files: "Project files" };

function errMsg(e: unknown, fallback: string) {
  return e instanceof ApiError ? e.message : fallback;
}

function statusOf(p: Provider): { label: string; tone: BadgeTone } {
  if (p.connection?.status === "connected") return { label: "Connected", tone: "success" };
  if (p.connection?.status === "error") return { label: "Needs attention", tone: "warning" };
  if (!p.configured) return { label: "Not configured", tone: "neutral" };
  return { label: "Not connected", tone: "neutral" };
}

function HostingerDialog({ open, onClose, wsId, initialEmail }: { open: boolean; onClose: () => void; wsId: string; initialEmail: string }) {
  const qc = useQueryClient();
  const [form, setForm] = React.useState({ email: initialEmail, password: "", imap_host: "", imap_port: "", smtp_host: "", smtp_port: "" });
  const [advanced, setAdvanced] = React.useState(false);
  React.useEffect(() => {
    if (open) { setForm({ email: initialEmail, password: "", imap_host: "", imap_port: "", smtp_host: "", smtp_port: "" }); setAdvanced(false); }
  }, [open, initialEmail]);
  const set = (k: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement>) => setForm((f) => ({ ...f, [k]: e.target.value }));
  const save = useMutation({
    mutationFn: () => api.post<Provider>(`/workspaces/${wsId}/connectivity/hostinger_mail/credentials`, {
      email: form.email.trim(), password: form.password,
      imap_host: form.imap_host.trim() || null, imap_port: form.imap_port ? Number(form.imap_port) : null,
      smtp_host: form.smtp_host.trim() || null, smtp_port: form.smtp_port ? Number(form.smtp_port) : null,
    }),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: ["workspace", wsId, "connectivity"] });
      toast.success("Hostinger Mail connected");
      onClose();
    },
  });
  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent title="Connect Hostinger Mail" description="We sign in to your mailbox over IMAP to check the details before saving. The password is stored encrypted and never shown again.">
        <form className="grid gap-4" onSubmit={(e) => { e.preventDefault(); save.mutate(); }}>
          <Field id="hm-email" label="Email address"><Input type="email" autoComplete="username" required value={form.email} onChange={set("email")} /></Field>
          <Field id="hm-password" label="Password" hint="The mailbox password from Hostinger hPanel → Emails.">
            <Input type="password" autoComplete="current-password" required value={form.password} onChange={set("password")} />
          </Field>
          <button type="button" className="justify-self-start text-xs text-[var(--muted)] underline hover:text-[var(--fg)]" aria-expanded={advanced} onClick={() => setAdvanced((a) => !a)}>
            {advanced ? "Hide server settings" : "Server settings (optional)"}
          </button>
          {advanced && (
            <div className="grid gap-3 sm:grid-cols-[1fr_6rem]">
              <Field id="hm-imap-host" label="IMAP server"><Input placeholder="imap.hostinger.com" value={form.imap_host} onChange={set("imap_host")} /></Field>
              <Field id="hm-imap-port" label="Port"><Input inputMode="numeric" placeholder="993" value={form.imap_port} onChange={set("imap_port")} /></Field>
              <Field id="hm-smtp-host" label="SMTP server"><Input placeholder="smtp.hostinger.com" value={form.smtp_host} onChange={set("smtp_host")} /></Field>
              <Field id="hm-smtp-port" label="Port"><Input inputMode="numeric" placeholder="465" value={form.smtp_port} onChange={set("smtp_port")} /></Field>
              <p className="text-xs text-[var(--muted)] sm:col-span-2">IMAP uses SSL/TLS on 993. SMTP uses SSL/TLS on 465 or STARTTLS on 587.</p>
            </div>
          )}
          {save.error && <p role="alert" className="text-sm text-[var(--danger)]">{errMsg(save.error, "Couldn't connect the mailbox")}</p>}
          <DialogFooter>
            <Button type="button" variant="secondary" onClick={onClose}>Cancel</Button>
            <Button type="submit" loading={save.isPending} disabled={!form.email.trim() || !form.password}>Verify &amp; connect</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function ProviderCard({ p, wsId, canManage, onCredentials, onDisconnect }: {
  p: Provider; wsId: string; canManage: boolean; onCredentials: () => void; onDisconnect: () => void;
}) {
  const qc = useQueryClient();
  const Glyph = ICON[p.icon] ?? Link2;
  const st = statusOf(p);
  const c = p.connection;
  const connect = useMutation({
    mutationFn: () => api.post<{ authorization_url: string }>(`/workspaces/${wsId}/connectivity/${p.key}/authorize`),
    onSuccess: (r) => { window.location.assign(r.authorization_url); },
    onError: (e) => toast.error(errMsg(e, `Couldn't start ${p.name} sign-in`)),
  });
  const test = useMutation({
    mutationFn: () => api.post<{ ok: boolean; message: string }>(`/workspaces/${wsId}/connectivity/${p.key}/test`),
    onSuccess: async (r) => {
      await qc.invalidateQueries({ queryKey: ["workspace", wsId, "connectivity"] });
      if (r.ok) toast.success(r.message); else toast.error(r.message);
    },
    onError: (e) => toast.error(errMsg(e, "Couldn't test the connection")),
  });
  const startConnect = () => (p.auth === "oauth" ? connect.mutate() : onCredentials());

  return (
    <Card className="grid gap-4 p-5">
      <div className="flex items-start gap-3">
        <span className="grid size-10 shrink-0 place-items-center rounded-[var(--radius-md)] bg-[var(--accent-soft)] text-[var(--accent-strong)]">
          <Glyph className="size-5" aria-hidden />
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="font-semibold">{p.name}</h2>
            <Badge tone={st.tone}>
              {st.tone === "success" ? <CheckCircle2 className="size-3" aria-hidden /> : st.tone === "warning" ? <AlertTriangle className="size-3" aria-hidden /> : null}
              {st.label}
            </Badge>
          </div>
          <p className="mt-1 text-sm text-[var(--muted)]">{p.description}</p>
          <p className="mt-2 flex flex-wrap gap-1">
            {p.capabilities.map((cap) => <Badge key={cap}>{CAPABILITY[cap] ?? cap}</Badge>)}
          </p>
        </div>
      </div>

      {c && (
        <dl className="grid gap-1 rounded-[var(--radius-md)] bg-[var(--surface-2)] px-3 py-2 text-sm sm:grid-cols-[8rem_1fr]">
          <dt className="text-[var(--muted)]">Account</dt>
          <dd className="truncate">{c.account_email ?? c.account_name ?? "—"}</dd>
          {c.details.imap_host && <><dt className="text-[var(--muted)]">Servers</dt><dd className="truncate">{String(c.details.imap_host)}:{String(c.details.imap_port)} · {String(c.details.smtp_host)}:{String(c.details.smtp_port)}</dd></>}
          <dt className="text-[var(--muted)]">Last checked</dt>
          <dd>{c.last_verified_at ? formatDistanceToNow(new Date(c.last_verified_at), { addSuffix: true }) : "Never"}</dd>
          {c.connected_by_name && <><dt className="text-[var(--muted)]">Connected by</dt><dd className="truncate">{c.connected_by_name}</dd></>}
          {c.last_error && <><dt className="text-[var(--danger)]">Problem</dt><dd className="text-[var(--danger)]">{c.last_error}</dd></>}
        </dl>
      )}

      {!p.configured && !c && (
        <div className="flex gap-2 rounded-[var(--radius-md)] border border-dashed border-[var(--border)] px-3 py-2 text-sm">
          <ServerCog className="mt-0.5 size-4 shrink-0 text-[var(--muted)]" aria-hidden />
          <div className="grid gap-1">
            <p className="font-medium">Not configured on the server</p>
            {canManage && p.missing_env.length > 0 ? (
              <p className="text-[var(--muted)]">
                Ask whoever runs Aayama to set{" "}
                {p.missing_env.map((v, i) => <React.Fragment key={v}>{i > 0 && ", "}<code className="rounded bg-[var(--surface-2)] px-1 font-mono text-xs">{v}</code></React.Fragment>)}
                {" "}in the API environment and restart it.
              </p>
            ) : <p className="text-[var(--muted)]">A server administrator needs to set this integration up first.</p>}
          </div>
        </div>
      )}

      {canManage ? (
        <div className="flex flex-wrap justify-end gap-2">
          {c ? (
            <>
              <Button variant="ghost" onClick={onDisconnect}><Unplug /> Disconnect</Button>
              {p.configured && <Button variant="secondary" loading={connect.isPending} onClick={startConnect}><PlugZap /> Reconnect</Button>}
              {p.configured && <Button variant="secondary" loading={test.isPending} onClick={() => test.mutate()}><RefreshCw /> Test</Button>}
            </>
          ) : (
            <Button disabled={!p.configured} loading={connect.isPending} onClick={startConnect}><PlugZap /> Connect</Button>
          )}
        </div>
      ) : (
        <p className="text-xs text-[var(--muted)]">Only workspace managers can connect or change integrations.</p>
      )}
    </Card>
  );
}

export default function ConnectivitySettings() {
  const ws = useRequiredWorkspace();
  const qc = useQueryClient();
  const canManage = usePermission("connectivity.manage");
  const key = ["workspace", ws.id, "connectivity", "providers"];
  const { data, isLoading, error, refetch } = useQuery({ queryKey: key, queryFn: () => api.get<Provider[]>(`/workspaces/${ws.id}/connectivity/providers`) });
  const [hostinger, setHostinger] = React.useState(false);
  const [disconnect, setDisconnect] = React.useState<Provider | null>(null);
  const remove = useMutation({
    mutationFn: (p: Provider) => api.del(`/workspaces/${ws.id}/connectivity/${p.key}`),
    onSuccess: async (_r, p) => {
      await qc.invalidateQueries({ queryKey: ["workspace", ws.id, "connectivity"] });
      await qc.invalidateQueries({ queryKey: ["workspace", ws.id, "documents", "onedrive"] });
      toast.success(`${p.name} disconnected`);
      setDisconnect(null);
    },
    onError: (e) => toast.error(errMsg(e, "Couldn't disconnect")),
  });

  if (isLoading) return <LoadingRows rows={6} />;
  if (error) return <ErrorState error={error} retry={refetch} />;
  if (!data?.length) return <KiriEmpty title="No integrations available" description="This server has no integrations installed." icon="link" />;
  const hostingerEmail = data.find((p) => p.key === "hostinger_mail")?.connection?.account_email ?? "";

  return (
    <div className="grid gap-4">
      <p className="text-sm text-[var(--muted)]">
        Connect outside services to this workspace. Passwords and sign-in tokens are encrypted on the server and never shown in the browser.
      </p>
      <div className="grid gap-4 lg:grid-cols-2">
        {data.map((p) => (
          <ProviderCard key={p.key} p={p} wsId={ws.id} canManage={canManage}
            onCredentials={() => setHostinger(true)} onDisconnect={() => setDisconnect(p)} />
        ))}
      </div>
      <HostingerDialog open={hostinger} onClose={() => setHostinger(false)} wsId={ws.id} initialEmail={hostingerEmail} />
      <Dialog open={!!disconnect} onOpenChange={(o) => !o && setDisconnect(null)}>
        <DialogContent title={`Disconnect ${disconnect?.name ?? ""}?`}
          description={disconnect?.key === "onedrive"
            ? "Project files stay in OneDrive, but Aayama will stop showing them until OneDrive is connected again."
            : "The stored sign-in is deleted from Aayama. You can connect again at any time."}>
          <DialogFooter>
            <Button variant="secondary" onClick={() => setDisconnect(null)}>Cancel</Button>
            <Button variant="danger" loading={remove.isPending} onClick={() => disconnect && remove.mutate(disconnect)}><Unplug /> Disconnect</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
