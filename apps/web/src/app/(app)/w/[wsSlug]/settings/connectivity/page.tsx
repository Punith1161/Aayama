"use client";
import * as React from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { formatDistanceToNow } from "date-fns";
import { AlertTriangle, CheckCircle2, Cloud, Copy, ExternalLink, Inbox, KeyRound, Link2, Mail, PlugZap, RefreshCw, ServerCog, Trash2, Unplug } from "lucide-react";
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
interface CredentialField { key: string; label: string; secret: boolean; required: boolean; help: string; placeholder: string; env: string }
interface CredentialValue { key: string; set: boolean; value: string | null }
interface AppCredentials {
  source: "workspace" | "env" | null;
  fields: CredentialValue[];
  stored: boolean;
  error: string | null;
  updated_at: string | null;
  updated_by_name: string | null;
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
  encryption_ready: boolean;
  setup: { fields: CredentialField[]; steps: string[]; url: string | null } | null;
  app_credentials: AppCredentials | null;
}

const ICON: Record<string, React.ComponentType<{ className?: string; "aria-hidden"?: boolean }>> = { mail: Mail, inbox: Inbox, cloud: Cloud };
const CAPABILITY: Record<string, string> = { "mail.read": "Read mail", "mail.send": "Send mail", files: "Project files" };

function errMsg(e: unknown, fallback: string) {
  return e instanceof ApiError ? e.message : fallback;
}

function statusOf(p: Provider): { label: string; tone: BadgeTone } {
  if (p.connection?.status === "connected") return { label: "Connected", tone: "success" };
  if (p.connection?.status === "error") return { label: "Needs attention", tone: "warning" };
  if (!p.configured) return { label: "Not set up", tone: "neutral" };
  return { label: "Not connected", tone: "neutral" };
}

/** The OAuth redirect URI for this web origin (the API only accepts origins in APP_BASE_URL / CORS_ORIGINS). */
function useRedirectUri() {
  const [uri, setUri] = React.useState("");
  React.useEffect(() => { setUri(`${window.location.origin}/connect/callback`); }, []);
  return uri;
}

function CopyValue({ value, label }: { value: string; label: string }) {
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(value);
      toast.success(`${label} copied`);
    } catch {
      toast.error("Couldn't copy. Select the text and copy it instead.");
    }
  };
  return (
    <span className="mt-1 flex items-center gap-1 rounded-[var(--radius-md)] border border-[var(--border)] bg-[var(--surface-2)] py-1 pl-2 pr-1">
      <code className="min-w-0 flex-1 select-all break-all font-mono text-xs">{value || "…"}</code>
      <Button type="button" size="icon-sm" variant="ghost" aria-label={`Copy ${label}`} disabled={!value} onClick={copy}><Copy /></Button>
    </span>
  );
}

function SetupStep({ text, redirectUri }: { text: string; redirectUri: string }) {
  const [before, after] = text.split("{redirect_uri}");
  if (after === undefined) return <>{text}</>;
  return <>{before}<CopyValue value={redirectUri} label="Redirect URI" />{after}</>;
}

function AppCredentialsDialog(props: { p: Provider; open: boolean; onClose: () => void; wsId: string; onConnect: () => void }) {
  const { p, open, onClose } = props;
  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent wide title={`Set up ${p.name}`}
        description={`Create an OAuth app for ${p.name}, then paste its details here. They are stored for this workspace only; secrets are encrypted and never shown again.`}>
        {/* Content mounts on open, so the form starts fresh each time and background refetches don't reset typing. */}
        <AppCredentialsForm {...props} />
      </DialogContent>
    </Dialog>
  );
}

function AppCredentialsForm({ p, onClose, wsId, onConnect }: {
  p: Provider; onClose: () => void; wsId: string; onConnect: () => void;
}) {
  const qc = useQueryClient();
  const redirectUri = useRedirectUri();
  const fields = p.setup?.fields ?? [];
  const current = p.app_credentials;
  const stored = current?.source === "workspace" ? current : null;
  // The client ID comes back only as its last characters, so it is entered again; the tenant is shown in
  // full and prefilled. Secrets left empty keep the stored value.
  const [values, setValues] = React.useState<Record<string, string>>(() => Object.fromEntries(fields.map((f) => {
    const v = stored?.fields.find((x) => x.key === f.key)?.value;
    return [f.key, v && !f.secret && !v.startsWith("…") ? v : ""];
  })));
  const [confirmRemove, setConfirmRemove] = React.useState(false);

  const invalidate = () => qc.invalidateQueries({ queryKey: ["workspace", wsId, "connectivity"] });
  const save = useMutation<Provider, Error, "close" | "connect">({
    mutationFn: () => api.put<Provider>(`/workspaces/${wsId}/connectivity/${p.key}/app-credentials`, {
      values: Object.fromEntries(Object.entries(values).map(([k, v]) => [k, v.trim() || null])),
    }),
    onSuccess: async (r, then) => {
      await invalidate();
      toast.success(`${p.name} app credentials saved`);
      if (r.connection?.status === "error" && p.connection?.status === "connected") toast.message(`${p.name} needs to be connected again with the new app`);
      onClose();
      if (then === "connect") onConnect();
    },
  });
  const remove = useMutation({
    mutationFn: () => api.del(`/workspaces/${wsId}/connectivity/${p.key}/app-credentials`),
    onSuccess: async () => { await invalidate(); toast.success(`${p.name} app credentials removed`); onClose(); },
    onError: (e) => toast.error(errMsg(e, "Couldn't remove the app credentials")),
  });
  const isSet = (key: string) => !!stored?.fields.find((x) => x.key === key)?.set;
  const missingRequired = fields.some((f) => f.required && !values[f.key]?.trim() && !(f.secret && isSet(f.key)));
  const busy = save.isPending || remove.isPending;

  return (
    <form className="grid gap-5" onSubmit={(e) => { e.preventDefault(); save.mutate("connect"); }}>
      {p.setup && p.setup.steps.length > 0 && (
        <section aria-labelledby={`${p.key}-steps`} className="grid gap-2 rounded-[var(--radius-md)] bg-[var(--surface-2)] p-3 text-sm">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 id={`${p.key}-steps`} className="font-medium">How to create the app</h3>
            {p.setup.url && (
              <a href={p.setup.url} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-xs text-[var(--accent-strong)] underline">
                Open console <ExternalLink className="size-3" aria-hidden />
              </a>
            )}
          </div>
          <ol className="grid list-decimal gap-2 pl-5 text-[var(--muted)]">
            {p.setup.steps.map((step) => <li key={step}><SetupStep text={step} redirectUri={redirectUri} /></li>)}
          </ol>
        </section>
      )}
      <div className="grid gap-4">
        {fields.map((f) => {
          const keep = f.secret && isSet(f.key);
          return (
            <Field key={f.key} id={`${p.key}-app-${f.key}`} label={f.required ? f.label : `${f.label} (optional)`}
              hint={[f.help, keep ? "Leave empty to keep the stored value." : ""].filter(Boolean).join(" ")}>
              <Input type={f.secret ? "password" : "text"} autoComplete="off" spellCheck={false}
                required={f.required && !keep} placeholder={keep ? "•••••••• (stored)" : f.placeholder}
                value={values[f.key] ?? ""} onChange={(e) => setValues((v) => ({ ...v, [f.key]: e.target.value }))} />
            </Field>
          );
        })}
        {stored && <p className="text-xs text-[var(--muted)]">The client ID is shown only as its last characters ({stored.fields.find((x) => x.key === "client_id")?.value ?? "—"}); enter it again to save changes. A different client ID means existing connections must be connected again.</p>}
      </div>
      {save.error && <p role="alert" className="text-sm text-[var(--danger)]">{errMsg(save.error, "Couldn't save the app credentials")}</p>}
      <DialogFooter className="sm:items-center">
        {stored && (confirmRemove ? (
          <span className="flex flex-wrap items-center gap-2 sm:mr-auto">
            <span className="text-xs text-[var(--muted)]">Remove for this workspace?</span>
            <Button type="button" size="sm" variant="danger" loading={remove.isPending} onClick={() => remove.mutate()}>Remove</Button>
            <Button type="button" size="sm" variant="ghost" onClick={() => setConfirmRemove(false)}>Keep</Button>
          </span>
        ) : (
          <Button type="button" variant="ghost" className="sm:mr-auto" disabled={busy} onClick={() => setConfirmRemove(true)}><Trash2 /> Remove</Button>
        ))}
        <Button type="button" variant="secondary" disabled={busy} onClick={onClose}>Cancel</Button>
        <Button type="button" variant="secondary" loading={save.isPending && save.variables === "close"} disabled={busy || missingRequired}
          onClick={() => save.mutate("close")}>Save</Button>
        <Button type="submit" loading={save.isPending && save.variables === "connect"} disabled={busy || missingRequired}><PlugZap /> Save &amp; connect</Button>
      </DialogFooter>
    </form>
  );
}

function AppSource({ app }: { app: AppCredentials }) {
  const clientId = app.fields.find((f) => f.key === "client_id")?.value;
  const tenant = app.fields.find((f) => f.key === "tenant")?.value;
  if (app.source === "workspace") {
    return (
      <>
        <dt className="text-[var(--muted)]">App</dt>
        <dd className="truncate">This workspace's app{clientId ? ` (client ${clientId})` : ""}{tenant ? ` · tenant ${tenant}` : ""}</dd>
      </>
    );
  }
  if (app.source === "env") {
    return (
      <>
        <dt className="text-[var(--muted)]">App</dt>
        <dd className="truncate">Server default{clientId ? ` (client ${clientId})` : ""}</dd>
      </>
    );
  }
  return null;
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
  const [setupOpen, setSetupOpen] = React.useState(false);
  const qc = useQueryClient();
  const Glyph = ICON[p.icon] ?? Link2;
  const st = statusOf(p);
  const c = p.connection;
  const app = p.app_credentials;
  const needsSetup = p.auth === "oauth" && !p.configured;
  const connect = useMutation({
    mutationFn: () => api.post<{ authorization_url: string }>(`/workspaces/${wsId}/connectivity/${p.key}/authorize`,
      { redirect_uri: `${window.location.origin}/connect/callback` }),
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

      {(c || (canManage && app?.source)) && (
        <dl className="grid gap-1 rounded-[var(--radius-md)] bg-[var(--surface-2)] px-3 py-2 text-sm sm:grid-cols-[8rem_1fr]">
          {canManage && app && <AppSource app={app} />}
          {c && <>
          <dt className="text-[var(--muted)]">Account</dt>
          <dd className="truncate">{c.account_email ?? c.account_name ?? "—"}</dd>
          {c.details.imap_host && <><dt className="text-[var(--muted)]">Servers</dt><dd className="truncate">{String(c.details.imap_host)}:{String(c.details.imap_port)} · {String(c.details.smtp_host)}:{String(c.details.smtp_port)}</dd></>}
          <dt className="text-[var(--muted)]">Last checked</dt>
          <dd>{c.last_verified_at ? formatDistanceToNow(new Date(c.last_verified_at), { addSuffix: true }) : "Never"}</dd>
          {c.connected_by_name && <><dt className="text-[var(--muted)]">Connected by</dt><dd className="truncate">{c.connected_by_name}</dd></>}
          {c.last_error && <><dt className="text-[var(--danger)]">Problem</dt><dd className="text-[var(--danger)]">{c.last_error}</dd></>}
          </>}
        </dl>
      )}

      {!p.encryption_ready && (
        <div role="note" className="flex gap-2 rounded-[var(--radius-md)] border border-dashed border-[var(--border)] px-3 py-2 text-sm">
          <ServerCog className="mt-0.5 size-4 shrink-0 text-[var(--muted)]" aria-hidden />
          <p className="text-[var(--muted)]">The server has no secret to encrypt saved sign-ins with. Whoever runs Aayama needs to set{" "}
            <code className="rounded bg-[var(--surface-2)] px-1 font-mono text-xs">JOIN_CODE_PEPPER</code> or{" "}
            <code className="rounded bg-[var(--surface-2)] px-1 font-mono text-xs">CONNECTIVITY_ENCRYPTION_KEY</code>.</p>
        </div>
      )}

      {p.encryption_ready && needsSetup && (
        <div className="flex gap-2 rounded-[var(--radius-md)] border border-dashed border-[var(--border)] px-3 py-2 text-sm">
          <KeyRound className="mt-0.5 size-4 shrink-0 text-[var(--muted)]" aria-hidden />
          <div className="grid gap-1">
            <p className="font-medium">App credentials needed</p>
            {app?.error ? <p className="text-[var(--danger)]">{app.error}</p> : canManage ? (
              <p className="text-[var(--muted)]">{p.name} sign-in needs an OAuth app. Create one in a few minutes and add its client ID and secret here.</p>
            ) : <p className="text-[var(--muted)]">A workspace manager needs to set this integration up first.</p>}
          </div>
        </div>
      )}

      {canManage ? (
        <div className="flex flex-wrap justify-end gap-2">
          {p.auth === "oauth" && p.setup && p.encryption_ready && (
            <Button variant={needsSetup ? "primary" : "ghost"} onClick={() => setSetupOpen(true)}>
              <KeyRound /> {needsSetup ? "Set up app credentials" : "App credentials"}
            </Button>
          )}
          {c ? (
            <>
              <Button variant="ghost" onClick={onDisconnect}><Unplug /> Disconnect</Button>
              {p.configured && <Button variant="secondary" loading={connect.isPending} onClick={startConnect}><PlugZap /> Reconnect</Button>}
              {p.configured && <Button variant="secondary" loading={test.isPending} onClick={() => test.mutate()}><RefreshCw /> Test</Button>}
            </>
          ) : (
            !needsSetup && <Button disabled={!p.configured} loading={connect.isPending} onClick={startConnect}><PlugZap /> Connect</Button>
          )}
        </div>
      ) : (
        <p className="text-xs text-[var(--muted)]">Only workspace managers can connect or change integrations.</p>
      )}
      {canManage && p.setup && (
        <AppCredentialsDialog p={p} open={setupOpen} onClose={() => setSetupOpen(false)} wsId={wsId} onConnect={() => connect.mutate()} />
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
        Connect outside services to this workspace. Gmail and OneDrive sign in through an OAuth app that a workspace manager sets up here; client secrets, passwords and sign-in tokens are encrypted on the server and never shown in the browser.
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
