import { useQuery } from "@tanstack/react-query";
import { api, type WorkspaceInfo } from "@aayama/sdk";

export type Kind = "income" | "expense" | "transfer";
export type PaymentMethod = "cash" | "upi" | "debit_card" | "credit_card" | "net_banking" | "wallet" | "other";

export const PAYMENT_METHODS: { value: PaymentMethod; label: string }[] = [
  { value: "upi", label: "UPI" },
  { value: "cash", label: "Cash" },
  { value: "debit_card", label: "Debit card" },
  { value: "credit_card", label: "Credit card" },
  { value: "net_banking", label: "Net banking" },
  { value: "wallet", label: "Wallet" },
  { value: "other", label: "Other" },
];
export const paymentLabel = (m: string) => PAYMENT_METHODS.find((p) => p.value === m)?.label ?? m;

export interface Transaction {
  id: string;
  project_id: string | null;
  kind: Kind;
  amount_minor: number;
  currency: string;
  category: string;
  account_id: string | null;
  account_name: string | null;
  to_account_id: string | null;
  occurred_on: string;
  note: string;
  source_ref: string | null;
  payment_method: PaymentMethod;
  created_at: string;
  updated_at: string;
  running_net_minor: number | null;
}
export interface Totals { currency: string; income_minor: number; expense_minor: number; net_minor: number; count: number }
export interface TransactionPage { items: Transaction[]; next_cursor: string | null; totals: Totals[] }
export interface Category { id: string; name: string; kind: "income" | "expense"; color: string }
export interface Account { id: string; name: string; kind: "cash" | "bank" | "card" | "wallet"; currency: string; archived_at: string | null }
export interface Meta { currency: string; today: string; categories: Category[]; accounts: Account[] }
export interface Budget {
  id: string; category: string; period_month: string; amount_minor: number; currency: string;
  spent_minor: number; percent: number; over: boolean; exceeded_at: string | null;
}
export interface Summary {
  month: string; currency: string; income_minor: number; expense_minor: number; net_minor: number;
  today_expense_minor: number; by_category: { category: string; amount_minor: number }[];
  trend: { month: string; income_minor: number; expense_minor: number }[];
}
export interface TxFilters {
  month?: string; category?: string; kind?: string; q?: string;
  /** Inclusive ISO dates. */
  from?: string; to?: string; payment_method?: PaymentMethod;
}

export interface ExpenseStats {
  currency: string; date_from: string; date_to: string; today: string;
  totals: { total_minor: number; count: number; days: number; avg_per_day_minor: number; avg_per_expense_minor: number };
  by_day: { date: string; amount_minor: number; count: number }[];
  by_week: { week_start: string; amount_minor: number; count: number }[];
  by_category: { category: string; color: string | null; amount_minor: number; count: number; percent: number }[];
  by_payment_method: { payment_method: PaymentMethod; amount_minor: number; count: number; percent: number }[];
  trend: { month: string; amount_minor: number; count: number; change_percent: number | null }[];
  month_over_month: { month: string; amount_minor: number; previous_month: string; previous_amount_minor: number; change_minor: number; change_percent: number | null };
  snapshot: {
    today_minor: number; week_minor: number; month_minor: number; month_days: number; avg_per_day_minor: number;
    previous_month_minor: number; previous_month_to_date_minor: number; change_percent: number | null;
  };
  other_currency_count: number;
}
export interface StatsFilters { from?: string; to?: string; category?: string; payment_method?: PaymentMethod; months?: number }

const base = (ws: string) => `/workspaces/${ws}/money`;

export const moneyApi = {
  meta: (ws: string) => api.get<Meta>(`${base(ws)}/meta`),
  list: (ws: string, f: TxFilters & { cursor?: string; limit?: number }) =>
    api.get<TransactionPage>(`${base(ws)}/transactions`, { query: { ...f } }),
  get: (ws: string, id: string) => api.raw<Transaction>("GET", `${base(ws)}/transactions/${id}`),
  create: (ws: string, body: Record<string, unknown>, idem: string) =>
    api.post<Transaction>(`${base(ws)}/transactions`, body, { idempotencyKey: idem }),
  update: (ws: string, id: string, body: Record<string, unknown>, etag?: string | null) =>
    api.raw<Transaction>("PATCH", `${base(ws)}/transactions/${id}`, { body, etag }),
  remove: (ws: string, id: string) => api.del(`${base(ws)}/transactions/${id}`),
  budgets: (ws: string, month: string) => api.get<Budget[]>(`${base(ws)}/budgets`, { query: { month } }),
  putBudget: (ws: string, body: { category: string; month: string; amount_minor: number }) => api.put<Budget>(`${base(ws)}/budgets`, body),
  removeBudget: (ws: string, id: string) => api.del(`${base(ws)}/budgets/${id}`),
  expenseStats: (ws: string, f: StatsFilters) => api.get<ExpenseStats>(`${base(ws)}/expenses/stats`, { query: { ...f } }),
  summary: (ws: string, month?: string) => api.get<Summary>(`${base(ws)}/summary`, { query: { month } }),
  exportMonth: (ws: string, month: string) => api.get<{ filename: string; content_type: string; content: string }>(`${base(ws)}/export`, { query: { month } }),
};

export const keys = {
  all: (ws: string) => ["workspace", ws, "money"] as const,
  meta: (ws: string) => ["workspace", ws, "money", "meta"] as const,
  txs: (ws: string, f: TxFilters | Record<string, unknown>) => ["workspace", ws, "money", "transactions", f] as const,
  budgets: (ws: string, month: string) => ["workspace", ws, "money", "budgets", month] as const,
  summary: (ws: string, month?: string) => ["workspace", ws, "money", "summary", month ?? "current"] as const,
  expenseStats: (ws: string, f: StatsFilters) => ["workspace", ws, "money", "expense-stats", f] as const,
};

/** Last workspace currency we saw; quick-capture previews (which are synchronous) use it. */
let knownCurrency = "INR";
export const lastKnownCurrency = () => knownCurrency;

export function useMoneyMeta(ws: WorkspaceInfo) {
  return useQuery({
    queryKey: keys.meta(ws.id),
    queryFn: async () => {
      const m = await moneyApi.meta(ws.id);
      knownCurrency = m.currency;
      return m;
    },
    staleTime: 60_000,
  });
}

export function monthOf(d: Date | string = new Date()): string {
  if (typeof d === "string") return d.slice(0, 7);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
}

export function shiftMonth(month: string, delta: number): string {
  const [y, m] = month.split("-").map(Number) as [number, number];
  const idx = y * 12 + (m - 1) + delta;
  return `${Math.floor(idx / 12)}-${String((idx % 12) + 1).padStart(2, "0")}`;
}

export function monthLabel(month: string, style: "long" | "short" = "long"): string {
  const [y, m] = month.split("-").map(Number) as [number, number];
  return new Date(y, m - 1, 1).toLocaleDateString(undefined, { month: style, year: "numeric" });
}

export function localToday(): string {
  const d = new Date();
  return `${monthOf(d)}-${String(d.getDate()).padStart(2, "0")}`;
}

/** ISO date helpers on "YYYY-MM-DD" strings (calendar dates, no timezone shifts). */
export function parseDay(d: string): Date {
  const [y, m, day] = d.split("-").map(Number) as [number, number, number];
  return new Date(y, m - 1, day);
}

export function isoDay(d: Date): string {
  return `${monthOf(d)}-${String(d.getDate()).padStart(2, "0")}`;
}

export function addDays(d: string, n: number): string {
  const x = parseDay(d);
  x.setDate(x.getDate() + n);
  return isoDay(x);
}

/** Monday of the week containing `d`. */
export function weekStartOf(d: string): string {
  return addDays(d, -((parseDay(d).getDay() + 6) % 7));
}
