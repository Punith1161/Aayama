import { formatMoney, newIdempotencyKey, parseMoney, type QuickCaptureProvider } from "@aayama/sdk";
import { lastKnownCurrency, localToday, moneyApi } from "./api";

/** Keyword → category. First match wins; checked against whole words of the note. */
const EXPENSE_KEYWORDS: [string, string[]][] = [
  ["Food", ["lunch", "dinner", "breakfast", "coffee", "tea", "snack", "snacks", "food", "restaurant", "cafe", "swiggy", "zomato", "pizza", "biryani", "meal"]],
  ["Groceries", ["grocery", "groceries", "vegetables", "veggies", "fruits", "milk", "supermarket", "bigbasket", "blinkit", "zepto"]],
  ["Transport", ["uber", "ola", "taxi", "cab", "fuel", "petrol", "diesel", "metro", "bus", "train", "auto", "parking", "toll", "rapido"]],
  ["Rent", ["rent", "lease"]],
  ["Utilities", ["electricity", "internet", "wifi", "broadband", "phone", "mobile", "recharge", "gas", "water", "bill"]],
  ["Shopping", ["amazon", "flipkart", "clothes", "shoes", "shopping", "myntra", "gift"]],
  ["Health", ["medicine", "medicines", "doctor", "pharmacy", "hospital", "gym", "clinic"]],
  ["Entertainment", ["movie", "movies", "netflix", "spotify", "prime", "concert", "game", "games"]],
  ["Travel", ["flight", "hotel", "trip", "travel", "airbnb"]],
  ["Education", ["book", "books", "course", "class", "tuition", "udemy"]],
];
const INCOME_KEYWORDS: [string, string[]][] = [
  ["Salary", ["salary", "payroll", "paycheck", "wages"]],
  ["Freelance", ["freelance", "client", "gig", "consulting"]],
  ["Interest", ["interest", "dividend"]],
];
const SYMBOL_CURRENCY: Record<string, string> = { "₹": "INR", rs: "INR", "rs.": "INR", inr: "INR", $: "USD", usd: "USD", "€": "EUR", eur: "EUR", "£": "GBP", gbp: "GBP" };

export interface ParsedCapture {
  kind: "income" | "expense";
  amount_minor: number;
  currency: string | null;   // null → workspace default
  category: string;
  note: string;
}

// [+|-] [symbol] amount [symbol] rest — amount must be followed by a space or the end (so "500ml" is not money).
const PATTERN = /^\s*([+-])?\s*(₹|rs\.?|inr|usd|eur|gbp|\$|€|£)?\s*(\d[\d,]*(?:\.\d{1,2})?)(?=\s|$)\s*(₹|rs\.?|inr|usd|eur|gbp|\$|€|£)?\s*(.*)$/i;

export function pickCategory(note: string, kind: "income" | "expense"): string {
  const words = note.toLowerCase().split(/[^a-z]+/).filter(Boolean);
  for (const [cat, kws] of kind === "income" ? INCOME_KEYWORDS : EXPENSE_KEYWORDS) {
    if (kws.some((k) => words.includes(k))) return cat;
  }
  return kind === "income" ? "Other income" : "Other";
}

export function parseCapture(text: string): ParsedCapture | null {
  const m = PATTERN.exec(text);
  if (!m) return null;
  const [, sign, sym1, num, sym2, rest] = m;
  const sym = (sym1 ?? sym2 ?? "").toLowerCase();
  const currency = sym ? SYMBOL_CURRENCY[sym] ?? null : null;
  const amount = parseMoney(num!, currency ?? "INR");
  if (amount === null || amount <= 0) return null;
  const note = (rest ?? "").trim();
  const kind = sign === "+" ? "income" : "expense";
  // A bare number with no note and no symbol is too ambiguous to be money.
  if (!note && !sym && !sign) return null;
  return { kind, amount_minor: amount, currency, category: pickCategory(note, kind), note: note.charAt(0).toUpperCase() + note.slice(1) };
}

export function previewOf(p: ParsedCapture): string {
  const money = formatMoney(p.amount_minor, p.currency ?? lastKnownCurrency());
  return `${p.kind === "income" ? "Income" : "Expense"} ${money} · ${p.category} · today`;
}

export const moneyCapture: QuickCaptureProvider = {
  id: "money.transaction",
  label: "Money",
  match: (text) => {
    const p = parseCapture(text);
    if (!p) return 0;
    return p.currency || /^\s*[+-]/.test(text) ? 0.9 : 0.6;
  },
  preview: (text) => {
    const p = parseCapture(text);
    return p ? previewOf(p) : "Record a transaction";
  },
  run: async (text, { workspace }) => {
    const p = parseCapture(text);
    if (!p) throw new Error("Try something like “₹450 lunch” or “+5000 salary”");
    const tx = await moneyApi.create(workspace.id, {
      kind: p.kind, amount_minor: p.amount_minor, category: p.category, note: p.note,
      occurred_on: localToday(), ...(p.currency ? { currency: p.currency } : {}),
    }, newIdempotencyKey());
    return { href: `/w/${workspace.slug}/money?tx=${tx.id}`, message: `Recorded ${previewOf({ ...p, currency: tx.currency }).replace(" · today", "")}` };
  },
};
