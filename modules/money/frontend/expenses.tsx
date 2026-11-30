"use client";
import * as React from "react";
import { keepPreviousData, useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowDownRight, ArrowUpRight, Minus, Pencil, Plus, Trash2 } from "lucide-react";
import { Bar, BarChart, CartesianGrid, Cell, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { Badge, Button, Card, CardContent, CardHeader, CardTitle, Input, NativeSelect, Skeleton } from "@aayama/ui";
import {
  ApiError, ErrorState, LoadingRows, KiriEmpty, formatMoney, newIdempotencyKey, parseMoney, toast, usePermission,
  type WorkspaceInfo,
} from "@aayama/sdk";
import {
  PAYMENT_METHODS, addDays, keys, localToday, monthLabel, moneyApi, parseDay, paymentLabel, shiftMonth, useMoneyMeta,
  weekStartOf, type Category, type ExpenseStats, type PaymentMethod, type StatsFilters, type Transaction, type TxFilters,
} from "./api";
import { TransactionDialog } from "./tx-dialog";
import { compact, exp, major } from "./insights";

type View = "daily" | "weekly" | "monthly";
type Preset = "week" | "month" | "last_month" | "custom";

const VIEWS: { key: View; label: string }[] = [
  { key: "daily", label: "Daily" }, { key: "weekly", label: "Weekly" }, { key: "monthly", label: "Monthly" },
];
const PRESETS: { key: Preset; label: string }[] = [
  { key: "week", label: "This week" }, { key: "month", label: "This month" },
  { key: "last_month", label: "Last month" }, { key: "custom", label: "Custom" },
];
/** Payment-method series colours: design tokens only (the global palette is themeable). */
const METHOD_COLORS: Record<PaymentMethod, string> = {
  upi: "var(--accent)", cash: "var(--success)", debit_card: "var(--highlight)", credit_card: "var(--warning)",
  net_banking: "var(--accent-strong)", wallet: "var(--danger)", other: "var(--muted)",
};
const tooltipStyle = { background: "var(--surface)", border: "1px solid var(--border)", borderRadius: 8, color: "var(--fg)" };

function presetRange(p: Preset, today: string, custom: { from: string; to: string }): { from: string; to: string } {
  const monthStart = `${today.slice(0, 7)}-01`;
  if (p === "week") return { from: weekStartOf(today), to: today };
  if (p === "last_month") return { from: `${shiftMonth(today.slice(0, 7), -1)}-01`, to: addDays(monthStart, -1) };
  if (p === "custom" && custom.from && custom.to && custom.from <= custom.to) return custom;
  return { from: monthStart, to: today };
}

const shortDay = (d: string) => parseDay(d).toLocaleDateString(undefined, { day: "numeric", month: "short" });

function dayHeading(d: string, today: string) {
  if (d === today) return "Today";
  if (d === addDays(today, -1)) return "Yesterday";
  return parseDay(d).toLocaleDateString(undefined, { weekday: "long", day: "numeric", month: "short" });
}

function Segmented<T extends string>({ label, options, value, onChange }: {
  label: string; options: { key: T; label: string }[]; value: T; onChange: (v: T) => void;
}) {
  return (
    <div role="group" aria-label={label} className="inline-flex flex-wrap gap-0.5 rounded-[var(--radius-md)] bg-[var(--surface-2)] p-0.5">
      {options.map((o) => (
        <button key={o.key} type="button" aria-pressed={value === o.key} onClick={() => onChange(o.key)}
          className={`whitespace-nowrap rounded-[var(--radius-sm)] px-2.5 py-1 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)] ${value === o.key ? "bg-[var(--surface)] font-medium shadow-sm" : "text-[var(--muted)] hover:text-[var(--fg)]"}`}>
          {o.label}
        </button>
      ))}
    </div>
  );
}

// ------------------------------------------------------------------ page
export function ExpensesView({ ws }: { ws: WorkspaceInfo }) {
  const meta = useMoneyMeta(ws);
  const canCreate = usePermission("money.create");
  const today = meta.data?.today ?? localToday();
  const currency = meta.data?.currency ?? "INR";
  const categories = React.useMemo(() => (meta.data?.categories ?? []).filter((c) => c.kind === "expense"), [meta.data]);

  const [view, setView] = React.useState<View>("daily");
  const [preset, setPreset] = React.useState<Preset>("month");
  const [custom, setCustom] = React.useState({ from: "", to: "" });
  const [category, setCategory] = React.useState("");
  const [method, setMethod] = React.useState<PaymentMethod | "">("");
  const range = presetRange(preset, today, custom);
  const filters: StatsFilters = { ...range, months: 6, ...(category ? { category } : {}), ...(method ? { payment_method: method } : {}) };
  const stats = useQuery({
    queryKey: keys.expenseStats(ws.id, filters),
    queryFn: () => moneyApi.expenseStats(ws.id, filters),
    placeholderData: keepPreviousData,
  });
  const filtered = !!(category || method);
  const clear = () => { setCategory(""); setMethod(""); };

  return (
    <div className="grid gap-4">
      {canCreate && <QuickAdd ws={ws} today={today} currency={currency} categories={categories} />}

      <SummaryCards stats={stats.data} loading={stats.isLoading} error={stats.error} retry={stats.refetch} filtered={filtered} />

      <div className="flex flex-wrap items-center gap-2">
        <Segmented label="Chart view" options={VIEWS} value={view} onChange={setView} />
        <Segmented label="Period" options={PRESETS} value={preset} onChange={(p) => {
          if (p === "custom" && !custom.from) setCustom(range);
          setPreset(p);
        }} />
        {preset === "custom" && (
          <div className="flex flex-wrap items-center gap-1.5 text-sm">
            <label className="sr-only" htmlFor="exp-from">From</label>
            <Input id="exp-from" type="date" className="w-40" value={custom.from} max={custom.to || undefined}
              onChange={(e) => setCustom({ ...custom, from: e.target.value })} />
            <span aria-hidden className="text-[var(--muted)]">–</span>
            <label className="sr-only" htmlFor="exp-to">To</label>
            <Input id="exp-to" type="date" className="w-40" value={custom.to} min={custom.from || undefined}
              onChange={(e) => setCustom({ ...custom, to: e.target.value })} />
          </div>
        )}
        <div className="flex flex-wrap gap-2 sm:ml-auto">
          <label className="sr-only" htmlFor="exp-cat">Category</label>
          <NativeSelect id="exp-cat" className="w-[calc(50%-0.25rem)] sm:w-40" value={category} onChange={(e) => setCategory(e.target.value)}>
            <option value="">All categories</option>
            {categories.map((c) => <option key={c.id} value={c.name}>{c.name}</option>)}
            {category && !categories.some((c) => c.name === category) && <option value={category}>{category}</option>}
          </NativeSelect>
          <label className="sr-only" htmlFor="exp-pm">Payment method</label>
          <NativeSelect id="exp-pm" className="w-[calc(50%-0.25rem)] sm:w-40" value={method} onChange={(e) => setMethod(e.target.value as PaymentMethod | "")}>
            <option value="">All methods</option>
            {PAYMENT_METHODS.map((p) => <option key={p.value} value={p.value}>{p.label}</option>)}
          </NativeSelect>
          {filtered && <Button variant="ghost" size="sm" onClick={clear}>Clear</Button>}
        </div>
      </div>

      {stats.isLoading ? (
        <div className="grid gap-4 lg:grid-cols-3">
          <Skeleton className="h-72 lg:col-span-2" /><Skeleton className="h-72" />
          <Skeleton className="h-64 lg:col-span-2" /><Skeleton className="h-64" />
        </div>
      ) : stats.error ? null : stats.data ? (
        <Charts s={stats.data} view={view} onCategory={setCategory} onMethod={setMethod} />
      ) : null}

      <History ws={ws} today={today} stats={stats.data}
        filters={{ kind: "expense", ...range, ...(category ? { category } : {}), ...(method ? { payment_method: method } : {}) }}
        filtered={filtered} onClear={clear} canCreate={canCreate} />
    </div>
  );
}

// ------------------------------------------------------------------ quick add
function QuickAdd({ ws, today, currency, categories }: { ws: WorkspaceInfo; today: string; currency: string; categories: Category[] }) {
  const qc = useQueryClient();
  const amountRef = React.useRef<HTMLInputElement>(null);
  const [amount, setAmount] = React.useState("");
  const [category, setCategory] = React.useState("");
  const [method, setMethod] = React.useState<PaymentMethod>("upi");
  const [date, setDate] = React.useState("");
  const [note, setNote] = React.useState("");
  const [idem, setIdem] = React.useState(newIdempotencyKey);
  const [touched, setTouched] = React.useState(false);
  const minor = parseMoney(amount, currency);
  const valid = minor !== null && minor > 0;
  const day = date || today;

  const save = useMutation({
    mutationFn: () => moneyApi.create(ws.id, {
      kind: "expense", amount_minor: minor, currency, category: category.trim(), payment_method: method,
      occurred_on: day, note: note.trim(),
    }, idem),
    onSuccess: (t) => {
      qc.invalidateQueries({ queryKey: keys.all(ws.id) });
      toast.success(`Added ${formatMoney(t.amount_minor, t.currency)}${t.category ? ` · ${t.category}` : ""} · ${paymentLabel(t.payment_method)}`);
      setAmount(""); setNote(""); setDate(""); setTouched(false); setIdem(newIdempotencyKey());
      amountRef.current?.focus();
    },
    onError: (e) => toast.error(e instanceof ApiError ? e.message : "Couldn't add the expense"),
  });
  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    setTouched(true);
    if (!valid) { amountRef.current?.focus(); return; }
    if (!save.isPending) save.mutate();
  };
  const chipNames = new Set(categories.map((c) => c.name));
  const amountError = touched && amount !== "" && !valid;

  return (
    <Card className="p-3 sm:p-4">
      <form onSubmit={submit} aria-label="Quick add expense" className="grid gap-3">
        <div className="flex flex-wrap items-start gap-2">
          <div className="relative w-full sm:w-40">
            <label className="sr-only" htmlFor="qa-amount">Amount</label>
            <Input ref={amountRef} id="qa-amount" autoFocus inputMode="decimal" autoComplete="off" placeholder="Amount"
              value={amount} onChange={(e) => setAmount(e.target.value)} aria-invalid={amountError || undefined}
              aria-describedby={amountError ? "qa-amount-error" : undefined} className="pr-12 text-base font-semibold tabular-nums" />
            <span className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-xs text-[var(--muted)]">{currency}</span>
          </div>
          <label className="sr-only" htmlFor="qa-note">Description</label>
          <Input id="qa-note" className="min-w-0 flex-1 basis-48" maxLength={500} placeholder="What was it? (optional)"
            value={note} onChange={(e) => setNote(e.target.value)} />
          <label className="sr-only" htmlFor="qa-method">Payment method</label>
          <NativeSelect id="qa-method" className="w-[calc(50%-0.25rem)] sm:w-36" value={method}
            onChange={(e) => setMethod(e.target.value as PaymentMethod)}>
            {PAYMENT_METHODS.map((p) => <option key={p.value} value={p.value}>{p.label}</option>)}
          </NativeSelect>
          <label className="sr-only" htmlFor="qa-date">Date</label>
          <Input id="qa-date" type="date" className="w-[calc(50%-0.25rem)] sm:w-40" value={day} max={today}
            onChange={(e) => setDate(e.target.value)} />
          <Button type="submit" className="w-full sm:w-auto" loading={save.isPending}><Plus /> Add</Button>
        </div>
        {amountError && <p id="qa-amount-error" role="alert" className="-mt-1 text-xs font-medium text-[var(--danger)]">Enter a positive amount, e.g. 450 or 1,234.50</p>}
        <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Category">
          {categories.map((c) => {
            const on = category === c.name;
            return (
              <button key={c.id} type="button" aria-pressed={on} onClick={() => setCategory(on ? "" : c.name)}
                title={c.name} className={`inline-flex min-w-0 max-w-[12rem] items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)] ${on ? "border-[var(--accent)] bg-[var(--accent-soft)] font-medium text-[var(--accent-strong)]" : "border-[var(--border)] text-[var(--fg-2)] hover:bg-[var(--surface-2)]"}`}>
                <span aria-hidden className="size-2 shrink-0 rounded-full" style={{ background: c.color }} /><span className="min-w-0 truncate">{c.name}</span>
              </button>
            );
          })}
          <label className="sr-only" htmlFor="qa-cat-text">Other category</label>
          <Input id="qa-cat-text" className="h-7 w-36 text-xs" maxLength={40} placeholder="Other category…"
            value={chipNames.has(category) ? "" : category} onChange={(e) => setCategory(e.target.value)} />
        </div>
      </form>
    </Card>
  );
}

// ------------------------------------------------------------------ summary cards
function SummaryCards({ stats, loading, error, retry, filtered }: {
  stats?: ExpenseStats; loading: boolean; error: unknown; retry: () => void; filtered: boolean;
}) {
  if (loading) return <div className="grid grid-cols-2 gap-3 md:grid-cols-3 lg:grid-cols-5">{Array.from({ length: 5 }, (_, i) => <Skeleton key={i} className={`h-20 ${i === 4 ? "col-span-2 md:col-span-1" : ""}`} />)}</div>;
  if (error) return <ErrorState error={error} retry={retry} />;
  if (!stats) return null;
  const s = stats.snapshot;
  const c = stats.currency;
  const change = s.change_percent;
  const Arrow = change === null || change === 0 ? Minus : change > 0 ? ArrowUpRight : ArrowDownRight;
  const tone = change === null || change === 0 ? "text-[var(--muted)]" : change > 0 ? "text-[var(--danger)]" : "text-[var(--success)]";
  return (
    <section aria-label={filtered ? "Spending summary (filtered)" : "Spending summary"}>
      <dl className="grid auto-rows-fr grid-cols-2 gap-3 md:grid-cols-3 lg:grid-cols-5">
        <Stat label="Today" value={formatMoney(s.today_minor, c)} />
        <Stat label="This week" value={formatMoney(s.week_minor, c)} />
        <Stat label="This month" value={formatMoney(s.month_minor, c)} hint={`${s.month_days} ${s.month_days === 1 ? "day" : "days"} so far`} />
        <Stat label="Avg per day" value={formatMoney(s.avg_per_day_minor, c)} hint="This month" />
        <Card className="col-span-2 h-full min-w-0 p-4 md:col-span-1">
          <dt className="truncate text-xs text-[var(--muted)]">vs last month</dt>
          <dd className={`mt-1 flex items-center gap-1 text-lg font-semibold tabular-nums ${tone}`}>
            <Arrow className="size-4 shrink-0" aria-hidden />
            {change === null ? "—" : `${change > 0 ? "+" : change < 0 ? "−" : ""}${Math.abs(change)}%`}
            <span className="sr-only">{change === null ? "no comparison" : change > 0 ? "more than" : "less than"} last month</span>
          </dd>
          <dd className="mt-0.5 truncate text-xs text-[var(--muted)]">
            {s.previous_month_to_date_minor ? `${formatMoney(s.previous_month_to_date_minor, c)} by this day last month` : "Nothing spent by this day last month"}
          </dd>
        </Card>
      </dl>
      {filtered && <p className="mt-2 text-xs text-[var(--muted)]">Summary reflects the category and payment filters below.</p>}
    </section>
  );
}

function Stat({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <Card className="h-full min-w-0 p-4">
      <dt className="truncate text-xs text-[var(--muted)]">{label}</dt>
      <dd title={value} className="mt-1 truncate text-lg font-semibold tabular-nums">{value}</dd>
      {hint && <dd className="mt-0.5 truncate text-xs text-[var(--muted)]">{hint}</dd>}
    </Card>
  );
}

// ------------------------------------------------------------------ charts
function Charts({ s, view, onCategory, onMethod }: {
  s: ExpenseStats; view: View; onCategory: (c: string) => void; onMethod: (m: PaymentMethod) => void;
}) {
  const c = s.currency;
  const rangeLabel = `${shortDay(s.date_from)} – ${shortDay(s.date_to)}`;
  const mom = s.month_over_month;
  return (
    <div className="grid gap-4 lg:grid-cols-3">
      <Card className="min-w-0 lg:col-span-2">
        <CardHeader className="flex-wrap">
          <CardTitle>Spending over time</CardTitle>
          <span className="min-w-0 text-xs tabular-nums text-[var(--muted)]">
            {view === "monthly" ? `Last ${s.trend.length} months` : rangeLabel} · {formatMoney(s.totals.total_minor, c)} · avg {formatMoney(s.totals.avg_per_day_minor, c)}/day
          </span>
        </CardHeader>
        <CardContent><OverTimeChart s={s} view={view} /></CardContent>
      </Card>
      <Card className="min-w-0">
        <CardHeader><CardTitle>By category</CardTitle><span className="shrink-0 whitespace-nowrap text-xs tabular-nums text-[var(--muted)]">{rangeLabel}</span></CardHeader>
        <CardContent>
          <ShareList label="Spending by category" empty="No spending in this period."
            items={s.by_category.map((x) => ({ key: x.category, label: x.category, amount: x.amount_minor, percent: x.percent, color: x.color ?? "var(--accent)" }))}
            currency={c} onPick={onCategory} />
        </CardContent>
      </Card>
      <Card className="min-w-0 lg:col-span-2">
        <CardHeader className="flex-wrap">
          <CardTitle>Monthly trend</CardTitle>
          <MomLine s={s} />
        </CardHeader>
        <CardContent><TrendChart s={s} /></CardContent>
        <p className="sr-only">{monthLabel(mom.month.slice(0, 7))}: {formatMoney(mom.amount_minor, c)}; {monthLabel(mom.previous_month.slice(0, 7))}: {formatMoney(mom.previous_amount_minor, c)}.</p>
      </Card>
      <Card className="min-w-0">
        <CardHeader><CardTitle>By payment method</CardTitle></CardHeader>
        <CardContent>
          <ShareList label="Spending by payment method" empty="No spending in this period."
            items={s.by_payment_method.map((x) => ({ key: x.payment_method, label: paymentLabel(x.payment_method), amount: x.amount_minor, percent: x.percent, color: METHOD_COLORS[x.payment_method] }))}
            currency={c} onPick={(k) => onMethod(k as PaymentMethod)} />
        </CardContent>
      </Card>
      {s.other_currency_count > 0 && (
        <p className="text-xs text-[var(--muted)] lg:col-span-3">
          {s.other_currency_count} {s.other_currency_count === 1 ? "expense is" : "expenses are"} in another currency and not included in these totals.
        </p>
      )}
    </div>
  );
}

function MomLine({ s }: { s: ExpenseStats }) {
  const m = s.month_over_month;
  const pct = m.change_percent;
  const tone = pct === null || pct === 0 ? "neutral" : pct > 0 ? "danger" : "success";
  return (
    <span className="flex min-w-0 flex-wrap items-center gap-1.5 text-xs tabular-nums text-[var(--muted)]">
      {monthLabel(m.month.slice(0, 7), "short")} {formatMoney(m.amount_minor, s.currency)} vs {formatMoney(m.previous_amount_minor, s.currency)}
      <Badge tone={tone}>{pct === null ? "no data last month" : `${pct > 0 ? "+" : pct < 0 ? "−" : ""}${Math.abs(pct)}%`}</Badge>
    </span>
  );
}

function OverTimeChart({ s, view }: { s: ExpenseStats; view: View }) {
  const c = s.currency;
  const data = view === "daily"
    ? s.by_day.map((d) => ({ key: d.date, label: shortDay(d.date), minor: d.amount_minor, current: d.date === s.today }))
    : view === "weekly"
      ? s.by_week.map((w) => ({ key: w.week_start, label: `Wk ${shortDay(w.week_start)}`, minor: w.amount_minor, current: w.week_start === weekStartOf(s.today) }))
      : s.trend.map((t) => ({ key: t.month, label: monthLabel(t.month.slice(0, 7), "short"), minor: t.amount_minor, current: t.month.slice(0, 7) === s.today.slice(0, 7) }));
  if (data.every((d) => d.minor === 0)) return <p className="py-10 text-center text-sm text-[var(--muted)]">No spending in this period.</p>;
  const chart = data.map((d) => ({ ...d, value: major(d.minor, c) }));
  const desc = data.filter((d) => d.minor).map((d) => `${d.label} ${formatMoney(d.minor, c)}`).join(", ");
  return (
    <figure role="img" aria-label={`Spending ${view}: ${desc}`} className="h-60">
      <ResponsiveContainer width="100%" height="100%">
        <BarChart data={chart} margin={{ right: 4, left: 0 }}>
          <CartesianGrid vertical={false} stroke="var(--border)" />
          <XAxis dataKey="label" stroke="var(--muted)" fontSize={11} tickLine={false} interval="preserveStartEnd" minTickGap={12} />
          <YAxis tickFormatter={(v: number) => compact(v, c)} stroke="var(--muted)" fontSize={11} width={60} tickLine={false} />
          <Tooltip cursor={{ fill: "var(--surface-2)" }} contentStyle={tooltipStyle}
            formatter={(v) => [formatMoney(Math.round(Number(v) * 10 ** exp(c)), c), "Spent"]} />
          <Bar dataKey="value" name="Spent" radius={[4, 4, 0, 0]} isAnimationActive={false}>
            {chart.map((d) => <Cell key={d.key} fill={d.current ? "var(--highlight)" : "var(--accent)"} />)}
          </Bar>
        </BarChart>
      </ResponsiveContainer>
    </figure>
  );
}

function TrendChart({ s }: { s: ExpenseStats }) {
  const c = s.currency;
  const cur = s.month_over_month.month;
  const prev = s.month_over_month.previous_month;
  const data = s.trend.map((t) => ({ key: t.month, label: monthLabel(t.month.slice(0, 7), "short"), value: major(t.amount_minor, c), minor: t.amount_minor, change: t.change_percent }));
  if (data.every((d) => d.minor === 0)) return <p className="py-10 text-center text-sm text-[var(--muted)]">No spending in the last {data.length} months.</p>;
  const desc = data.map((d) => `${d.label} ${formatMoney(d.minor, c)}`).join(", ");
  return (
    <figure role="img" aria-label={`Spending by month: ${desc}`} className="h-56">
      <ResponsiveContainer width="100%" height="100%">
        <BarChart data={data} margin={{ right: 4, left: 0 }}>
          <CartesianGrid vertical={false} stroke="var(--border)" />
          <XAxis dataKey="label" stroke="var(--muted)" fontSize={11} tickLine={false} />
          <YAxis tickFormatter={(v: number) => compact(v, c)} stroke="var(--muted)" fontSize={11} width={60} tickLine={false} />
          <Tooltip cursor={{ fill: "var(--surface-2)" }} contentStyle={tooltipStyle}
            formatter={(v, _n, item) => {
              const ch = (item?.payload as { change?: number | null } | undefined)?.change;
              return [`${formatMoney(Math.round(Number(v) * 10 ** exp(c)), c)}${ch === null || ch === undefined ? "" : ` (${ch > 0 ? "+" : ""}${ch}% vs prev.)`}`, "Spent"];
            }} />
          <Bar dataKey="value" name="Spent" radius={[4, 4, 0, 0]} isAnimationActive={false}>
            {data.map((d) => <Cell key={d.key} fill={d.key === cur ? "var(--accent)" : d.key === prev ? "var(--highlight)" : "var(--muted)"} fillOpacity={d.key === cur || d.key === prev ? 1 : 0.45} />)}
          </Bar>
        </BarChart>
      </ResponsiveContainer>
      <figcaption className="mt-2 flex flex-wrap gap-3 text-xs text-[var(--muted)]">
        <span className="flex items-center gap-1"><span aria-hidden className="size-2 rounded-sm bg-[var(--accent)]" />{monthLabel(cur.slice(0, 7), "short")}</span>
        <span className="flex items-center gap-1"><span aria-hidden className="size-2 rounded-sm bg-[var(--highlight)]" />{monthLabel(prev.slice(0, 7), "short")}</span>
      </figcaption>
    </figure>
  );
}

function ShareList({ label, items, currency, empty, onPick }: {
  label: string; empty: string; currency: string; onPick: (key: string) => void;
  items: { key: string; label: string; amount: number; percent: number; color: string }[];
}) {
  if (!items.length) return <p className="py-6 text-center text-sm text-[var(--muted)]">{empty}</p>;
  const top = items[0]!.amount || 1;
  return (
    <ul className="grid gap-2.5" aria-label={`${label}, largest first`}>
      {items.map((x) => (
        <li key={x.key}>
          <button type="button" onClick={() => onPick(x.key)} aria-label={`${x.label}: ${formatMoney(x.amount, currency)}, ${x.percent}%. Filter by this`}
            className="block w-full rounded-[var(--radius-sm)] text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]">
            <span className="flex items-center justify-between gap-2 text-xs">
              <span className="flex min-w-0 items-center gap-1.5"><span aria-hidden className="size-2 shrink-0 rounded-full" style={{ background: x.color }} /><span className="min-w-0 truncate" title={x.label}>{x.label}</span></span>
              <span className="shrink-0 whitespace-nowrap tabular-nums text-[var(--fg-2)]">{formatMoney(x.amount, currency)} <span className="text-[var(--muted)]">· {x.percent}%</span></span>
            </span>
            <span aria-hidden className="mt-1 block h-1.5 w-full overflow-hidden rounded-full bg-[var(--surface-2)]">
              <span className="block h-full rounded-full transition-[width] duration-500 motion-reduce:transition-none" style={{ width: `${(x.amount / top) * 100}%`, background: x.color }} />
            </span>
          </button>
        </li>
      ))}
    </ul>
  );
}

// ------------------------------------------------------------------ history
function History({ ws, today, stats, filters, filtered, onClear, canCreate }: {
  ws: WorkspaceInfo; today: string; stats?: ExpenseStats; filters: TxFilters; filtered: boolean; onClear: () => void; canCreate: boolean;
}) {
  const qc = useQueryClient();
  const meta = useMoneyMeta(ws);
  const canUpdate = usePermission("money.update");
  const canDelete = usePermission("money.delete");
  const q = useInfiniteQuery({
    queryKey: keys.txs(ws.id, filters),
    queryFn: ({ pageParam }) => moneyApi.list(ws.id, { ...filters, cursor: pageParam, limit: 50 }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.next_cursor ?? undefined,
  });
  const [editId, setEditId] = React.useState<string | null>(null);
  const editing = useQuery({
    queryKey: ["workspace", ws.id, "money", "tx", editId],
    queryFn: () => moneyApi.get(ws.id, editId!),
    enabled: !!editId,
  });
  const remove = useMutation({
    mutationFn: (id: string) => moneyApi.remove(ws.id, id),
    onSuccess: () => { qc.invalidateQueries({ queryKey: keys.all(ws.id) }); toast.success("Expense deleted"); },
    onError: () => toast.error("Couldn't delete"),
  });

  const items = q.data?.pages.flatMap((p) => p.items) ?? [];
  const dayTotals = new Map((stats?.by_day ?? []).map((d) => [d.date, d.amount_minor]));
  const groups: { day: string; items: Transaction[] }[] = [];
  for (const t of items) {
    const last = groups[groups.length - 1];
    if (last && last.day === t.occurred_on) last.items.push(t);
    else groups.push({ day: t.occurred_on, items: [t] });
  }
  const colors = new Map((meta.data?.categories ?? []).filter((c) => c.kind === "expense").map((c) => [c.name, c.color]));
  const cur = stats?.currency ?? meta.data?.currency ?? "INR";

  return (
    <section aria-labelledby="exp-history" className="grid gap-2">
      <h2 id="exp-history" className="aay-section-title text-sm font-semibold">History</h2>
      {q.isLoading ? <LoadingRows rows={6} /> : q.error ? <ErrorState error={q.error} retry={q.refetch} /> : items.length === 0 ? (
        <KiriEmpty icon="wallet" title={filtered ? "No expenses match these filters" : "No expenses in this period"}
          description={filtered ? "Try clearing a filter." : canCreate ? "Type an amount in the bar above and press Enter." : "Expenses will appear here."}
          action={filtered ? <Button variant="secondary" onClick={onClear}>Clear filters</Button> : undefined} />
      ) : (
        <Card className="divide-y divide-[var(--border)] overflow-hidden">
          {groups.map((g) => {
            const sameCur = g.items.filter((t) => t.currency === cur).reduce((a, t) => a + t.amount_minor, 0);
            const total = dayTotals.get(g.day) ?? sameCur;
            return (
              <div key={g.day} role="group" aria-label={dayHeading(g.day, today)}>
                <div className="flex items-center justify-between gap-2 bg-[var(--surface-2)] px-4 py-1.5 text-xs">
                  <span className="min-w-0 truncate font-medium">{dayHeading(g.day, today)}</span>
                  <span className="shrink-0 whitespace-nowrap tabular-nums text-[var(--muted)]">{formatMoney(total, cur)}</span>
                </div>
                <ul className="divide-y divide-[var(--border)]">
                  {g.items.map((t) => (
                    <ExpenseRow key={t.id} t={t} color={colors.get(t.category)} canEdit={canUpdate} canDelete={canDelete}
                      onEdit={() => setEditId(t.id)}
                      onDelete={() => { if (window.confirm(`Delete this ${formatMoney(t.amount_minor, t.currency)} expense?`)) remove.mutate(t.id); }} />
                  ))}
                </ul>
              </div>
            );
          })}
          {q.hasNextPage && (
            <div className="p-3 text-center">
              <Button variant="ghost" size="sm" onClick={() => q.fetchNextPage()} loading={q.isFetchingNextPage}>Load more</Button>
            </div>
          )}
        </Card>
      )}
      <TransactionDialog ws={ws} open={!!editId && !!editing.data} onOpenChange={(o) => { if (!o) setEditId(null); }}
        tx={editing.data?.data} etag={editing.data?.etag} />
      {editId && editing.error && <ErrorState error={editing.error} retry={editing.refetch} />}
    </section>
  );
}

function ExpenseRow({ t, color, canEdit, canDelete, onEdit, onDelete }: {
  t: Transaction; color?: string; canEdit: boolean; canDelete: boolean; onEdit: () => void; onDelete: () => void;
}) {
  const title = t.note || t.category || "Expense";
  return (
    <li className="flex items-center gap-3 px-4 py-2 hover:bg-[var(--surface-2)]">
      <span aria-hidden className="size-2.5 shrink-0 rounded-full" style={{ background: color ?? "var(--muted)" }} />
      <div className="min-w-0 flex-1">
        <div className="truncate text-sm font-medium" title={title}>{title}</div>
        <div className="mt-0.5 flex min-w-0 flex-wrap items-center gap-1 text-xs text-[var(--muted)]">
          {t.category && t.note && <span className="min-w-0 max-w-[12rem] truncate" title={t.category}>{t.category}</span>}
          <Badge>{paymentLabel(t.payment_method)}</Badge>
          {t.account_name && <span className="min-w-0 max-w-[12rem] truncate" title={t.account_name}>{t.account_name}</span>}
          {t.source_ref?.startsWith("reimbursement:") && <Badge tone="warning">Reimbursement</Badge>}
        </div>
      </div>
      <span className="shrink-0 whitespace-nowrap text-sm font-medium tabular-nums">−{formatMoney(t.amount_minor, t.currency)}</span>
      <span className="flex shrink-0">
        {canEdit && <Button variant="ghost" size="icon-sm" aria-label={`Edit ${title}`} onClick={onEdit}><Pencil /></Button>}
        {canDelete && <Button variant="ghost" size="icon-sm" aria-label={`Delete ${title}`} onClick={onDelete}><Trash2 /></Button>}
      </span>
    </li>
  );
}
