"use client";
import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { formatDistanceToNow } from "date-fns";
import { toast } from "sonner";
import { LogOut, RotateCcw } from "lucide-react";
import { Avatar, Button, Card, CardContent, CardHeader, CardTitle, Field, Input, NativeSelect, Switch } from "@aayama/ui";
import type { Session } from "@supabase/supabase-js";
import { AppShell } from "@/components/shell/app-shell";
import { supabase } from "@/lib/supabase";
import { api } from "@/sdk/api";
import { qk, useMe } from "@/sdk/hooks";
import { ErrorState, LoadingRows, PageHeader, RoleChip } from "@/sdk/components";
import { useUi } from "@/sdk/ui-store";
import type { Me, OrgRole, UserInfo } from "@/sdk/types";
import { LiveRegion, errorMessage, useAnnouncer, useDocumentTitle, useFocusMainHeading } from "@/lib/a11y";

const CURRENCIES = ["INR", "USD", "EUR", "GBP", "AED", "SGD", "AUD", "CAD", "JPY"];

function timezones(): string[] {
  try {
    const intl = Intl as unknown as { supportedValuesOf?: (k: string) => string[] };
    return intl.supportedValuesOf?.("timeZone") ?? ["UTC"];
  } catch { return ["UTC"]; }
}

const schema = z.object({
  display_name: z.string().trim().min(1, "Name is required").max(80),
  avatar_url: z.string().url("Enter a full URL starting with https://").or(z.literal("")),
  timezone: z.string().min(1),
  currency: z.string().length(3),
});
type Form = z.infer<typeof schema>;

function Profile({ user, announce }: { user: UserInfo; announce: (m: string) => void }) {
  const qc = useQueryClient();
  const zones = React.useMemo(() => {
    const z = timezones();
    return z.includes(user.timezone) ? z : [user.timezone, ...z];
  }, [user.timezone]);
  const form = useForm<Form>({
    resolver: zodResolver(schema),
    values: { display_name: user.display_name, avatar_url: user.avatar_url ?? "", timezone: user.timezone, currency: user.currency },
  });
  const save = useMutation({
    mutationFn: (v: Form) => api.patch<UserInfo>("/me", { ...v, avatar_url: v.avatar_url || null, currency: v.currency.toUpperCase() }),
    onSuccess: async () => { await qc.invalidateQueries({ queryKey: qk.me }); announce("Profile saved."); toast.success("Profile saved"); },
    onError: (e) => toast.error(errorMessage(e, "Couldn't save")),
  });
  const err = form.formState.errors;
  const avatar = form.watch("avatar_url");
  const currencies = CURRENCIES.includes(user.currency) ? CURRENCIES : [user.currency, ...CURRENCIES];
  return (
    <Card>
      <CardHeader><CardTitle>Profile</CardTitle></CardHeader>
      <CardContent>
        <form className="grid max-w-lg gap-4" onSubmit={form.handleSubmit((v) => save.mutate(v))}>
          <div className="flex items-center gap-3">
            <Avatar name={form.watch("display_name") || user.email} src={avatar || null} size={48} />
            <p className="min-w-0 truncate text-sm text-[var(--muted)]" title={user.email}>{user.email}</p>
          </div>
          <Field id="acc-name" label="Display name" error={err.display_name?.message}><Input {...form.register("display_name")} autoComplete="name" /></Field>
          <Field id="acc-avatar" label="Avatar URL" error={err.avatar_url?.message}><Input type="url" {...form.register("avatar_url")} placeholder="https://…" /></Field>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field id="acc-tz" label="Timezone"><NativeSelect {...form.register("timezone")}>{zones.map((z) => <option key={z} value={z}>{z.replace(/_/g, " ")}</option>)}</NativeSelect></Field>
            <Field id="acc-cur" label="Currency"><NativeSelect {...form.register("currency")}>{currencies.map((c) => <option key={c} value={c}>{c}</option>)}</NativeSelect></Field>
          </div>
          <div><Button type="submit" loading={save.isPending} disabled={!form.formState.isDirty}>Save profile</Button></div>
        </form>
      </CardContent>
    </Card>
  );
}

function Appearance() {
  const { theme, setTheme, kiriEnabled, setKiri } = useUi();
  return (
    <Card>
      <CardHeader><CardTitle>Appearance</CardTitle></CardHeader>
      <CardContent className="grid max-w-lg gap-4">
        <fieldset>
          <legend className="mb-2 text-sm font-medium">Theme</legend>
          <div className="flex flex-wrap gap-2">
            {(["system", "light", "dark"] as const).map((t) => (
              <label key={t} className="flex cursor-pointer items-center gap-2 rounded-md border border-[var(--border)] px-3 py-1.5 text-sm capitalize has-[:checked]:border-[var(--accent)] has-[:checked]:bg-[var(--accent-soft)] has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-[var(--ring)]">
                <input type="radio" name="theme" value={t} checked={theme === t} onChange={() => setTheme(t)} className="sr-only" />{t}
              </label>
            ))}
          </div>
        </fieldset>
        <label className="flex items-center justify-between gap-3 text-sm">
          <span><span className="font-medium">Show Kiri</span><span className="block text-xs text-[var(--muted)]">Kiri the kingfisher keeps you company in empty states, onboarding and tours.</span></span>
          <Switch checked={kiriEnabled} onCheckedChange={setKiri} aria-label="Show Kiri" />
        </label>
      </CardContent>
    </Card>
  );
}

function Security() {
  const [session, setSession] = React.useState<Session | null>(null);
  const [busy, setBusy] = React.useState(false);
  React.useEffect(() => { supabase().auth.getSession().then(({ data }) => setSession(data.session)); }, []);
  const provider = (session?.user.app_metadata?.provider as string | undefined) ?? "email";
  return (
    <Card>
      <CardHeader><CardTitle>Security</CardTitle></CardHeader>
      <CardContent className="grid max-w-lg gap-3 text-sm">
        {session ? (
          <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1">
            <dt className="text-[var(--muted)]">Signed in with</dt><dd className="capitalize">{provider === "email" ? "Email link" : provider}</dd>
            {session.user.last_sign_in_at && <><dt className="text-[var(--muted)]">Last sign-in</dt><dd>{formatDistanceToNow(new Date(session.user.last_sign_in_at), { addSuffix: true })}</dd></>}
            {session.expires_at && <><dt className="text-[var(--muted)]">This session renews</dt><dd>{formatDistanceToNow(new Date(session.expires_at * 1000), { addSuffix: true })}</dd></>}
          </dl>
        ) : <LoadingRows rows={2} />}
        <div className="flex flex-wrap gap-2">
          <Button variant="secondary" onClick={() => supabase().auth.signOut()}><LogOut /> Sign out</Button>
          <Button variant="danger" loading={busy} onClick={async () => {
            setBusy(true);
            const { error } = await supabase().auth.signOut({ scope: "global" });
            if (error) { setBusy(false); toast.error(error.message); }
          }}>Sign out of all devices</Button>
        </div>
      </CardContent>
    </Card>
  );
}

function Invitations({ me, announce }: { me: Me; announce: (m: string) => void }) {
  const qc = useQueryClient();
  const router = useRouter();
  const accept = useMutation({
    mutationFn: (id: string) => api.post<{ status: string; organisation: { name: string; slug: string }; role: OrgRole }>(`/me/invitations/${id}/accept`),
    onSuccess: async (r) => { await qc.invalidateQueries({ queryKey: qk.me }); announce(`You joined ${r.organisation.name}.`); toast.success(`Joined ${r.organisation.name}`); router.push(`/o/${r.organisation.slug}`); },
    onError: (e) => toast.error(errorMessage(e)),
  });
  return (
    <Card>
      <CardHeader><CardTitle>Pending invitations</CardTitle></CardHeader>
      <CardContent>
        {me.invitations.length === 0 ? <p className="text-sm text-[var(--muted)]">No invitations right now. Have a code? <Link className="underline" href="/join">Join with a code</Link>.</p> : (
          <ul className="grid gap-2">
            {me.invitations.map((i) => (
              <li key={i.id} className="flex flex-wrap items-center gap-3 text-sm">
                <span className="min-w-0 flex-1 truncate font-medium" title={i.org_name}>{i.org_name}</span><RoleChip role={i.role} />
                <Button size="sm" loading={accept.isPending && accept.variables === i.id} onClick={() => accept.mutate(i.id)}>Accept</Button>
              </li>
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}

interface DeletedWs { id: string; name: string; slug: string; deleted_at: string; purge_after: string }

function RecentlyDeleted({ announce }: { announce: (m: string) => void }) {
  const qc = useQueryClient();
  const list = useQuery({ queryKey: ["workspaces", "deleted"], queryFn: () => api.get<DeletedWs[]>("/workspaces/deleted") });
  const restore = useMutation({
    mutationFn: (w: DeletedWs) => api.post(`/workspaces/${w.id}/restore`),
    onSuccess: async (_d, w) => { announce(`${w.name} restored.`); toast.success(`${w.name} restored`); await qc.invalidateQueries({ queryKey: qk.me }); qc.invalidateQueries({ queryKey: ["workspaces", "deleted"] }); },
    onError: (e) => toast.error(errorMessage(e)),
  });
  return (
    <Card>
      <CardHeader><CardTitle>Recently deleted workspaces</CardTitle></CardHeader>
      <CardContent>
        {list.isLoading ? <LoadingRows rows={2} /> : list.error ? <ErrorState error={list.error} retry={list.refetch} />
          : (list.data ?? []).length === 0 ? <p className="text-sm text-[var(--muted)]">Nothing deleted in the last 30 days.</p> : (
            <ul className="grid gap-2">
              {list.data!.map((w) => (
                <li key={w.id} className="flex flex-wrap items-center gap-3 text-sm">
                  <span className="min-w-0 flex-1"><span className="block truncate font-medium" title={w.name}>{w.name}</span>
                    <span className="block text-xs text-[var(--muted)]">Deleted {formatDistanceToNow(new Date(w.deleted_at), { addSuffix: true })} · gone for good {formatDistanceToNow(new Date(w.purge_after), { addSuffix: true })}</span></span>
                  <Button size="sm" variant="secondary" loading={restore.isPending && restore.variables?.id === w.id} onClick={() => restore.mutate(w)}><RotateCcw /> Restore</Button>
                </li>
              ))}
            </ul>
          )}
      </CardContent>
    </Card>
  );
}

export default function AccountPage() {
  const { data: me } = useMe();
  const [msg, announce] = useAnnouncer();
  useDocumentTitle("Account");
  useFocusMainHeading("account", !!me);
  return (
    <AppShell workspace={null}>
      <LiveRegion message={msg} />
      <PageHeader title="Account" description="Your profile, appearance and security." icon="settings" />
      {!me ? <LoadingRows /> : (
        <div className="grid gap-6 lg:grid-cols-2">
          <div className="grid min-w-0 content-start gap-6"><Profile user={me.user} announce={announce} /><Appearance /></div>
          <div className="grid min-w-0 content-start gap-6"><Security /><Invitations me={me} announce={announce} /><RecentlyDeleted announce={announce} /></div>
        </div>
      )}
    </AppShell>
  );
}
