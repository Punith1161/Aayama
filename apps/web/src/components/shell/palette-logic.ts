/**
 * Pure helpers behind the command palette's slash-command mode (parsing, ranking, recents).
 * Kept free of React so they can be unit-tested in node.
 */

export type CommandGroup = "Create" | "Go to" | "Workspace" | "Appearance" | "Help";
export const GROUP_ORDER: CommandGroup[] = ["Create", "Go to", "Workspace", "Appearance", "Help"];

export interface Searchable {
  name: string;
  aliases?: string[];
  title: string;
  keywords?: string[];
}

export interface ParsedSlash {
  /** Lower-cased command name typed after "/" (may be partial or empty). */
  name: string;
  /** Everything after the first whitespace, leading spaces removed. */
  arg: string;
  /** True once the user typed a space after the name, i.e. they are entering the argument. */
  hasArg: boolean;
}

/** "/task Buy paper" → {name:"task", arg:"Buy paper", hasArg:true}; null when text isn't a slash command. */
export function parseSlash(text: string): ParsedSlash | null {
  if (!text.startsWith("/")) return null;
  const m = /^(\S*)(\s+([\s\S]*))?$/.exec(text.slice(1));
  if (!m) return { name: "", arg: "", hasArg: false };
  return { name: (m[1] ?? "").toLowerCase(), arg: m[3] ?? "", hasArg: m[2] !== undefined };
}

/** Characters of `q` appear in order inside `s`. */
function subsequence(q: string, s: string) {
  let i = 0;
  for (const ch of s) if (ch === q[i]) i++;
  return i === q.length;
}

/** 0 = no match; higher is better. Empty query matches everything equally. */
export function scoreCommand(c: Searchable, query: string): number {
  const q = query.trim().toLowerCase();
  if (!q) return 1;
  const name = c.name.toLowerCase();
  if (name === q) return 100;
  const aliases = (c.aliases ?? []).map((a) => a.toLowerCase());
  if (aliases.includes(q)) return 90;
  if (name.startsWith(q)) return 80 - Math.min(20, name.length - q.length);
  if (aliases.some((a) => a.startsWith(q))) return 60;
  const title = c.title.toLowerCase();
  if (title.split(/\s+/).some((w) => w.startsWith(q))) return 50;
  if (q.length > 1 && title.includes(q)) return 35;
  if ((c.keywords ?? []).some((k) => k.toLowerCase().startsWith(q))) return 25;
  if (q.length > 1 && subsequence(q, name)) return 10;
  return 0;
}

/** Matching items, best first; ties keep their original order. */
export function filterCommands<T extends Searchable>(items: T[], query: string): T[] {
  return items
    .map((item, i) => ({ item, i, s: scoreCommand(item, query) }))
    .filter((x) => x.s > 0)
    .sort((a, b) => b.s - a.s || a.i - b.i)
    .map((x) => x.item);
}

/** Exact command by name or alias (used once the user typed a space). */
export function findCommand<T extends Searchable>(items: T[], name: string): T | undefined {
  const n = name.toLowerCase();
  return items.find((c) => c.name === n) ?? items.find((c) => (c.aliases ?? []).includes(n));
}

export interface CommandOption {
  value: string;
  label: string;
  description?: string;
  keywords?: string[];
}

export function filterOptions<T extends CommandOption>(options: T[], query: string): T[] {
  const q = query.trim().toLowerCase();
  if (!q) return options;
  return filterCommands(options.map((o) => ({ o, name: o.value, title: o.label, keywords: o.keywords })), q).map((x) => x.o);
}

/** Group items preserving the order in which each group first appears in `items`. */
export function groupBy<T extends { group: CommandGroup }>(items: T[], fixedOrder: boolean): [CommandGroup, T[]][] {
  const groups = new Map<CommandGroup, T[]>();
  if (fixedOrder) GROUP_ORDER.forEach((g) => groups.set(g, []));
  for (const it of items) {
    if (!groups.has(it.group)) groups.set(it.group, []);
    groups.get(it.group)!.push(it);
  }
  return [...groups.entries()].filter(([, v]) => v.length > 0);
}

// ------------------------------------------------------------------ recents (localStorage, best effort)
export const RECENT_KEY = "aayama.palette.recent";
export const RECENT_MAX = 5;

type KV = Pick<Storage, "getItem" | "setItem">;
const storage = (): KV | null => {
  try {
    return typeof window === "undefined" ? null : window.localStorage;
  } catch {
    return null;
  }
};

export function readRecents(kv: KV | null = storage()): string[] {
  try {
    const raw = kv?.getItem(RECENT_KEY);
    const v: unknown = raw ? JSON.parse(raw) : [];
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && x.startsWith("/")).slice(0, RECENT_MAX) : [];
  } catch {
    return [];
  }
}

/** Remember a command (most recent first, de-duplicated). Returns the new list. */
export function pushRecent(entry: string, kv: KV | null = storage()): string[] {
  const next = [entry, ...readRecents(kv).filter((e) => e !== entry)].slice(0, RECENT_MAX);
  try {
    kv?.setItem(RECENT_KEY, JSON.stringify(next));
  } catch {
    /* storage full or blocked: recents are a convenience */
  }
  return next;
}
