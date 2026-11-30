"use client";
import * as React from "react";
import { useRouter } from "next/navigation";
import { useQuery } from "@tanstack/react-query";
import { Command } from "cmdk";
import * as DialogPrimitive from "@radix-ui/react-dialog";
import {
  ArrowLeft, ArrowLeftRight, Bird, BookOpen, CalendarDays, CheckSquare, CircleHelp, Compass, CornerDownLeft, Droplets,
  History, Keyboard, LayoutDashboard, LayoutGrid, LifeBuoy, Lightbulb, Moon, NotebookPen, PanelLeft, Plug, Plus, Puzzle,
  Repeat, Settings, Slash, Sparkles, Sun, SunMoon, Timer, TrendingUp, Users, Wallet,
} from "lucide-react";
import { toast } from "sonner";
import { Kbd, cn } from "@aayama/ui";
import { api } from "@/sdk/api";
import { Icon } from "@/sdk/components";
import { manifestOf, useMe } from "@/sdk/hooks";
import { useUi } from "@/sdk/ui-store";
import type { EntitySummary, FrontendModule, Me, QuickCaptureProvider, WorkspaceInfo } from "@/sdk/types";
import { navFor, useEnabledFrontendModules } from "@/lib/modules";
import { LiveRegion } from "@/lib/a11y";
import {
  filterCommands, filterOptions, findCommand, groupBy, parseSlash, pushRecent, readRecents,
  type CommandGroup, type CommandOption, type Searchable,
} from "./palette-logic";
import { useTour } from "./tour";

function useDebounced<T>(value: T, ms = 200) {
  const [v, setV] = React.useState(value);
  React.useEffect(() => { const t = setTimeout(() => setV(value), ms); return () => clearTimeout(t); }, [value, ms]);
  return v;
}

const item = "group flex cursor-pointer items-center gap-2.5 rounded-[var(--radius-md)] px-2.5 py-2 text-sm text-[var(--fg-2)] [&_svg]:size-4 [&_svg]:shrink-0 [&_svg]:text-[var(--muted)] aria-selected:bg-[var(--surface-2)] aria-selected:text-[var(--fg)] data-[selected=true]:bg-[var(--surface-2)] data-[selected=true]:text-[var(--fg)] data-[disabled=true]:opacity-50";
const group = "px-1 py-1 [&_[cmdk-group-heading]]:px-2 [&_[cmdk-group-heading]]:py-1 [&_[cmdk-group-heading]]:text-[11px] [&_[cmdk-group-heading]]:font-semibold [&_[cmdk-group-heading]]:uppercase [&_[cmdk-group-heading]]:tracking-[0.06em] [&_[cmdk-group-heading]]:text-[var(--muted)]";
const tile = "grid size-7 shrink-0 place-items-center rounded-[var(--radius-sm)] border border-[var(--border)] bg-[var(--surface)] group-data-[selected=true]:border-[var(--border-strong)]";
const selectedKbd = "opacity-0 transition-opacity duration-100 group-data-[selected=true]:opacity-100 motion-reduce:transition-none";

// ------------------------------------------------------------------ command model
interface Option extends CommandOption { icon?: React.ReactNode }

interface CaptureSpec {
  provider: QuickCaptureProvider | null;
  /** Turns the typed argument into text the provider's parser understands. */
  toText: (arg: string) => string;
  example: string;
  fallbackHref: string | null;
  moduleName: string;
}

interface Cmd extends Searchable {
  id: string;
  group: CommandGroup;
  description: string;
  icon: React.ReactNode;
  /** Shown after the name, e.g. "<what> [when]". */
  argHint?: string;
  capture?: CaptureSpec;
  /** Arguments limited to a fixed set (theme, workspace…). */
  options?: Option[];
  /** For option commands `arg` is the chosen option value. */
  run?: (arg: string) => void | Promise<void>;
}

/** Slash names for module quick-capture providers we know; unknown providers get a generic command. */
const CREATE_SPECS: {
  name: string; aliases?: string[]; module: string; provider: string; page?: string; title: string; description: string;
  argHint: string; example: string; icon: React.ReactNode; toText: (a: string) => string;
}[] = [
  { name: "task", aliases: ["todo"], module: "tasks", provider: "tasks.capture", page: "tasks", title: "New task", description: "Create a task — understands dates, !priority, #labels and @me",
    argHint: "<title> [tomorrow] [!high] [#label]", example: "Buy paper tomorrow", icon: <CheckSquare />, toText: (a) => `task: ${a}` },
  { name: "note", module: "notes", provider: "notes.note", page: "notes", title: "New note", description: "Save a note — the first line becomes its title",
    argHint: "<title>", example: "Meeting notes", icon: <NotebookPen />, toText: (a) => `note: ${a}` },
  { name: "idea", module: "notes", provider: "notes.note", page: "notes", title: "New idea", description: "Jot down an idea (a note tagged #idea)",
    argHint: "<idea>", example: "Weekly newsletter for clients", icon: <Lightbulb />, toText: (a) => `idea: ${a}` },
  { name: "expense", aliases: ["spend", "spent"], module: "money", provider: "money.transaction", page: "money", title: "Record an expense", description: "Amount, what it was for and how you paid",
    argHint: "<amount> <what> [upi|cash|card]", example: "250 lunch upi", icon: <Wallet />, toText: (a) => a.replace(/^\s*[+-]\s*/, "") },
  { name: "income", aliases: ["earned"], module: "money", provider: "money.transaction", page: "money", title: "Record income", description: "Money that came in",
    argHint: "<amount> <source>", example: "5000 salary", icon: <TrendingUp />, toText: (a) => `+${a.replace(/^\s*[+-]\s*/, "")}` },
  { name: "event", aliases: ["meeting", "meet"], module: "calendar", provider: "calendar.event", page: "calendar", title: "New event", description: "Add something to your calendar",
    argHint: "<what> <when>", example: "Dentist on 12 Dec 10:30", icon: <CalendarDays />, toText: (a) => a },
  { name: "log", aliases: ["worklog", "time"], module: "worklogs", provider: "worklogs.log", page: "work-log", title: "Log work", description: "Record what you worked on and for how long",
    argHint: "<what> [30m|1h]", example: "Fixed invoice bug 30m", icon: <Timer />, toText: (a) => a },
  { name: "water", module: "habits", provider: "habits.water", page: "habits", title: "Log water", description: "Track today's water",
    argHint: "<amount>", example: "500ml", icon: <Droplets />, toText: (a) => `water ${a}` },
  { name: "read", module: "habits", provider: "habits.reading", page: "habits", title: "Log reading", description: "Pages read on your current book",
    argHint: "<pages>", example: "20 pages", icon: <BookOpen />, toText: (a) => (/^\d+$/.test(a.trim()) ? `read ${a.trim()} pages` : `read ${a}`) },
  { name: "habit", aliases: ["did", "done"], module: "habits", provider: "habits.check_in", page: "habits", title: "Check in a habit", description: "Mark a habit done for today",
    argHint: "<habit>", example: "Workout", icon: <Repeat />, toText: (a) => `did ${a}` },
];

const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");

interface BuildCtx {
  workspace: WorkspaceInfo | null;
  me: Me | undefined;
  modules: FrontendModule[];
  theme: string;
  kiriEnabled: boolean;
  go: (href: string) => void;
  close: () => void;
  setText: (t: string) => void;
  showShortcuts: () => void;
}

function buildCommands(c: BuildCtx): Cmd[] {
  const { workspace: ws, me, go, close } = c;
  const out: Cmd[] = [];
  const nav = ws ? navFor(ws) : [];

  // Create — from enabled modules' quick-capture providers.
  if (ws) {
    const providers = new Map<string, { p: QuickCaptureProvider; module: string }>();
    for (const m of c.modules) for (const p of m.quickCapture ?? []) providers.set(p.id, { p, module: m.key });
    const used = new Set<string>();
    for (const s of CREATE_SPECS) {
      if (!ws.modules.includes(s.module)) continue;
      const found = providers.get(s.provider);
      if (found) used.add(s.provider);
      const moduleNav = nav.filter((n) => n.module === s.module);
      out.push({
        id: `create.${s.name}`, name: s.name, aliases: s.aliases, group: "Create", title: s.title, description: s.description,
        icon: s.icon, argHint: s.argHint, keywords: [s.module],
        capture: {
          provider: found?.p ?? null, toText: s.toText, example: s.example, moduleName: manifestOf(s.module)?.name ?? s.module,
          fallbackHref: (moduleNav.find((n) => n.key === s.page) ?? moduleNav[0])?.href ?? null,
        },
      });
    }
    const taken = new Set(out.map((x) => x.name));
    for (const [id, { p, module }] of providers) {
      if (used.has(id)) continue;
      let name = slug(p.label) || slug(id);
      if (taken.has(name)) name = `${module}-${name}`;
      taken.add(name);
      out.push({
        id: `create.${id}`, name, group: "Create", title: `New ${p.label.toLowerCase()}`, description: `Quick capture into ${manifestOf(module)?.name ?? module}`,
        icon: <Sparkles />, argHint: "<text>", keywords: [module],
        capture: { provider: p, toText: (a) => a, example: "", moduleName: manifestOf(module)?.name ?? module, fallbackHref: nav.find((n) => n.module === module)?.href ?? null },
      });
    }
  }

  // Go to
  if (ws) out.push({ id: "go.dashboard", name: "dashboard", aliases: ["home"], group: "Go to", title: "Dashboard", description: `${ws.name} dashboard`, icon: <LayoutDashboard />, run: () => go(`/w/${ws.slug}`) });
  out.push({ id: "go.myday", name: "myday", aliases: ["today"], group: "Go to", title: "My Day", description: "Everything due today, across workspaces", icon: <Sun />, run: () => go("/today") });
  if (ws && nav.length) {
    out.push({
      id: "go.module", name: "go", group: "Go to", title: "Go to a module", description: "Jump to any enabled module", icon: <Compass />, argHint: "<module>",
      keywords: nav.map((n) => n.label.toLowerCase()),
      options: nav.map((n) => ({ value: n.key, label: n.label, description: manifestOf(n.module)?.name, icon: <Icon name={n.icon} />, keywords: [n.label, n.module] })),
      run: (key) => { const n = nav.find((x) => x.key === key); if (n) go(n.href); },
    });
  }

  // Workspace
  if (ws) {
    const base = `/w/${ws.slug}/settings`;
    out.push(
      { id: "ws.settings", name: "settings", aliases: ["preferences"], group: "Workspace", title: "Workspace settings", description: "Name, colour and general settings", icon: <Settings />, run: () => go(base) },
      { id: "ws.modules", name: "modules", group: "Workspace", title: "Modules", description: "Turn modules on or off", icon: <Puzzle />, run: () => go(`${base}/modules`) },
      { id: "ws.sidebar", name: "sidebar", group: "Workspace", title: "Customize sidebar", description: "Reorder, hide or pin sidebar items", icon: <PanelLeft />, run: () => go(`${base}/modules#sidebar`) },
      { id: "ws.connectivity", name: "connectivity", aliases: ["integrations", "connect"], group: "Workspace", title: "Connectivity", description: "Connected accounts and integrations", icon: <Plug />, run: () => go(`${base}/connectivity`) },
    );
    if (ws.type === "organisation") {
      out.push({ id: "ws.members", name: "members", aliases: ["people", "invite"], group: "Workspace", title: "Members", description: "Who's in this workspace", icon: <Users />, run: () => go(`${base}/members`) });
    }
    out.push({
      id: "ws.customize", name: "customize", aliases: ["widgets"], group: "Workspace", title: "Customize dashboard", description: "Add, move and resize dashboard widgets", icon: <LayoutGrid />,
      run: () => { useUi.getState().setCustomizeRequested(true); go(`/w/${ws.slug}`); },
    });
    if (ws.modules.includes("projects")) {
      out.push({
        id: "ws.new", name: "new", group: "Workspace", title: "New…", description: "Create a project", icon: <Plus />, argHint: "project",
        options: [{ value: "project", label: "New project", description: "Owned work with a team", icon: <Icon name="folder-kanban" /> }],
        run: (v) => { if (v === "project") go(`/w/${ws.slug}/projects?new=1`); },
      });
    }
  }
  const workspaces = (me?.workspaces ?? []).filter((w) => !w.archived_at);
  if (workspaces.length > 1 || (workspaces.length === 1 && !ws)) {
    out.push({
      id: "ws.switch", name: "switch", aliases: ["workspace", "ws"], group: "Workspace", title: "Switch workspace", description: "Jump to another workspace", icon: <ArrowLeftRight />, argHint: "<workspace>",
      options: workspaces.map((w) => ({
        value: w.slug, label: w.name, description: w.id === ws?.id ? "Current" : w.org_name ?? (w.type === "personal" ? "Personal" : undefined),
        icon: <span className="size-3 rounded-sm" style={{ background: w.color }} aria-hidden />, keywords: [w.name],
      })),
      run: (s) => go(`/w/${s}`),
    });
  }

  // Appearance
  const cur = (v: string) => (v === c.theme ? "Current" : undefined);
  out.push(
    {
      id: "look.theme", name: "theme", aliases: ["dark", "light"], group: "Appearance", title: "Change theme", description: `Light, dark or match your system (now ${c.theme})`, icon: <SunMoon />, argHint: "light|dark|system",
      options: [
        { value: "light", label: "Light", description: cur("light"), icon: <Sun /> },
        { value: "dark", label: "Dark", description: cur("dark"), icon: <Moon /> },
        { value: "system", label: "Match system", description: cur("system"), icon: <SunMoon />, keywords: ["auto"] },
      ],
      run: (v) => { useUi.getState().setTheme(v as "light" | "dark" | "system"); close(); toast.success(`Theme: ${v}`); },
    },
    {
      id: "look.kiri", name: "kiri", aliases: ["mascot"], group: "Appearance", title: "Kiri the mascot", description: `Show or hide Kiri (now ${c.kiriEnabled ? "on" : "off"})`, icon: <Bird />, argHint: "on|off",
      options: [
        { value: "on", label: "Kiri on", description: c.kiriEnabled ? "Current" : undefined, icon: <Bird /> },
        { value: "off", label: "Kiri off", description: c.kiriEnabled ? undefined : "Current", icon: <Bird /> },
      ],
      run: (v) => { useUi.getState().setKiri(v === "on"); close(); toast.success(v === "on" ? "Kiri is back" : "Kiri is resting"); },
    },
  );

  // Help
  out.push(
    { id: "help.tour", name: "tour", group: "Help", title: "Replay the tour", description: "Kiri shows you around", icon: <CircleHelp />, run: () => { close(); window.setTimeout(() => useTour.getState().start(), 180); } },
    { id: "help.help", name: "help", aliases: ["commands", "?"], group: "Help", title: "All commands", description: "List every slash command", icon: <LifeBuoy />, run: () => c.setText("/") },
    { id: "help.shortcuts", name: "shortcuts", aliases: ["keys", "keyboard"], group: "Help", title: "Keyboard shortcuts", description: "Keys that work across Aayama", icon: <Keyboard />, run: () => c.showShortcuts() },
  );
  return out;
}

const takesArg = (c: Cmd) => !!(c.capture || c.options);

// ------------------------------------------------------------------ component
export function CommandPalette({ workspace }: { workspace: WorkspaceInfo | null }) {
  const router = useRouter();
  const open = useUi((s) => s.commandOpen);
  const setCommandOpen = useUi((s) => s.setCommandOpen);
  const theme = useUi((s) => s.theme);
  const kiriEnabled = useUi((s) => s.kiriEnabled);
  const [text, setText] = React.useState("");
  const [view, setView] = React.useState<"main" | "shortcuts">("main");
  const [recents, setRecents] = React.useState<string[]>([]);
  const inputRef = React.useRef<HTMLInputElement>(null);
  const listRef = React.useRef<HTMLDivElement>(null);
  const slash = parseSlash(text);
  const q = useDebounced(slash ? "" : text.trim());
  const { data: me } = useMe();
  const { data: modules } = useEnabledFrontendModules(workspace);
  const [running, setRunning] = React.useState(false);

  React.useEffect(() => {
    // Bubble phase on window: the notes editor stops Ctrl+K propagation so the palette stays closed while typing there.
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") { e.preventDefault(); setCommandOpen(!useUi.getState().commandOpen); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [setCommandOpen]);
  React.useEffect(() => {
    if (open) setRecents(readRecents());
    else { setText(""); setView("main"); }
  }, [open]);

  const { data: results } = useQuery({
    queryKey: ["search", q, workspace?.id],
    queryFn: () => api.get<EntitySummary[]>("/search", { query: { q, limit: 12 } }),
    enabled: open && q.length > 1,
  });

  const go = (href: string) => { setCommandOpen(false); router.push(href); };
  const close = () => setCommandOpen(false);
  const focusInput = () => requestAnimationFrame(() => inputRef.current?.focus());
  const changeText = (t: string) => { setText(t); setView("main"); focusInput(); };

  const commands = buildCommands({
    workspace, me, modules: modules ?? [], theme, kiriEnabled, go, close, setText: changeText,
    showShortcuts: () => { setText(""); setView("shortcuts"); },
  });

  async function capture(p: QuickCaptureProvider, input: string) {
    if (!workspace || running) return;
    setRunning(true);
    try {
      const out = await p.run(input, { workspace, navigate: go });
      toast.success(out.message ?? `${p.label}: done`, out.href ? { action: { label: "Open", onClick: () => router.push(out.href!) } } : undefined);
      setCommandOpen(false);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Couldn't capture that");
    } finally {
      setRunning(false);
    }
  }

  const remember = (entry: string) => setRecents(pushRecent(entry));

  async function execute(cmd: Cmd, rawArg: string) {
    const arg = rawArg.trim();
    if (cmd.capture) {
      const c = cmd.capture;
      remember(`/${cmd.name} `);
      if (arg && c.provider) return capture(c.provider, c.toText(arg));
      if (c.fallbackHref) {
        go(c.fallbackHref);
        if (arg) toast.info(`Opened ${c.moduleName} — add “${arg}” there.`);
      } else {
        toast.error(`${c.moduleName} isn't available here`);
      }
      return;
    }
    if (cmd.options) {
      const opt = cmd.options.find((o) => o.value === arg.toLowerCase()) ?? (arg ? filterOptions(cmd.options, arg)[0] : undefined);
      if (!opt) return changeText(`/${cmd.name} `);
      remember(`/${cmd.name} ${opt.value}`);
      return cmd.run?.(opt.value);
    }
    remember(`/${cmd.name}`);
    return cmd.run?.(arg);
  }

  /** Pick a command from the list: commands needing input complete into the input instead of running. */
  const pick = (cmd: Cmd) => (takesArg(cmd) ? changeText(`/${cmd.name} `) : execute(cmd, ""));

  const runRecent = (entry: string) => {
    const s = parseSlash(entry);
    const cmd = s && findCommand(commands, s.name);
    if (!s || !cmd) return;
    if (cmd.capture || (cmd.options && !s.arg)) return changeText(`/${cmd.name} `);
    void execute(cmd, s.arg);
  };

  // Escape backs out one level (shortcuts → main, argument → command list, command list → search) before closing.
  const onEscape = (e: KeyboardEvent) => {
    if (view === "shortcuts") { e.preventDefault(); setView("main"); focusInput(); return; }
    if (!slash) return;
    e.preventDefault();
    changeText(slash.hasArg || slash.name ? "/" : "");
  };

  // Tab completes the highlighted command / option. Values → completion text, rebuilt every render.
  const completions = new Map<string, string>();
  const onInputKey = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key !== "Tab" || e.shiftKey || !slash) return;
    const sel = listRef.current?.querySelector<HTMLElement>('[cmdk-item][data-selected="true"]');
    const done = sel ? completions.get(sel.getAttribute("data-value") ?? "") : undefined;
    e.preventDefault(); // keep focus in the palette while in command mode
    if (done && done !== text) setText(done);
  };

  // ---------------------------------------------------------------- rows
  const commandRow = (c: Cmd, value = `cmd:${c.id}`) => {
    completions.set(value, takesArg(c) ? `/${c.name} ` : `/${c.name}`);
    return (
      <Command.Item key={value} value={value} onSelect={() => pick(c)} className={item}>
        <span className={tile} aria-hidden>{c.icon}</span>
        <span className="min-w-0 flex-1">
          <span className="flex items-baseline gap-1.5">
            <span className="font-medium text-[var(--fg)]">/{c.name}</span>
            {c.argHint && <span className="truncate font-mono text-[11px] text-[var(--muted)]">{c.argHint}</span>}
          </span>
          <span className="block truncate text-xs text-[var(--muted)]">{c.description}</span>
        </span>
        <span className={selectedKbd} aria-hidden><Kbd>{takesArg(c) ? "Tab" : "↵"}</Kbd></span>
      </Command.Item>
    );
  };
  const optionRow = (c: Cmd, o: Option) => {
    const value = `opt:${c.id}:${o.value}`;
    completions.set(value, `/${c.name} ${o.value}`);
    return (
      <Command.Item key={value} value={value} onSelect={() => execute(c, o.value)} className={item}>
        <span className={tile} aria-hidden>{o.icon ?? c.icon}</span>
        <span className="min-w-0 flex-1">
          <span className="block truncate text-[var(--fg)]">{o.label}</span>
          <span className="block truncate font-mono text-[11px] text-[var(--muted)]">/{c.name} {o.value}{o.description ? <span className="font-sans"> · {o.description}</span> : null}</span>
        </span>
        <span className={selectedKbd} aria-hidden><Kbd>↵</Kbd></span>
      </Command.Item>
    );
  };

  // ---------------------------------------------------------------- what to show
  const active = slash?.hasArg ? findCommand(commands, slash.name) : undefined;
  const mode: "search" | "list" | "arg" | "shortcuts" = view === "shortcuts" ? "shortcuts" : !slash ? "search" : active ? "arg" : "list";

  const providers: QuickCaptureProvider[] = (modules ?? []).flatMap((m) => m.quickCapture ?? []);
  const ranked = mode === "search" && text.trim() && workspace
    ? providers.map((p) => ({ p, score: p.match(text.trim()) })).filter((x) => x.score > 0).sort((a, b) => b.score - a.score)
    : [];
  const wsSlugById = new Map(me?.workspaces.map((w) => [w.id, w.slug]));
  const recentCmds = recents
    .map((entry) => { const s = parseSlash(entry); const cmd = s ? findCommand(commands, s.name) : undefined; return cmd ? { entry, cmd } : null; })
    .filter((x): x is { entry: string; cmd: Cmd } => !!x);

  const recentGroup = recentCmds.length > 0 && (
    <Command.Group heading="Recent" className={group}>
      {recentCmds.map(({ entry, cmd }) => {
        const value = `recent:${entry}`;
        completions.set(value, entry);
        return (
          <Command.Item key={value} value={value} onSelect={() => runRecent(entry)} className={item}>
            <span className={tile} aria-hidden>{cmd.icon}</span>
            <span className="min-w-0 flex-1">
              <span className="block truncate font-medium text-[var(--fg)]">{entry.trim()}</span>
              <span className="block truncate text-xs text-[var(--muted)]">{cmd.title}</span>
            </span>
            <History className="size-3.5 opacity-60" aria-hidden />
          </Command.Item>
        );
      })}
    </Command.Group>
  );

  let body: React.ReactNode = null;
  let count = 0;
  let emptyText = "No results.";

  if (mode === "list") {
    const query = slash!.name;
    const matches = filterCommands(commands, query);
    const goCmd = commands.find((c) => c.id === "go.module");
    // "/notes" also offers "/go notes" so module names work as shortcuts.
    const goHits = goCmd?.options && query.length >= 2 ? filterOptions(goCmd.options, query).slice(0, 4) : [];
    count = matches.length + goHits.length + (query ? 0 : recentCmds.length);
    emptyText = `No command matches “/${query}”. Backspace to see them all.`;
    const groups = groupBy(matches, !query);
    if (goHits.length && !groups.some(([g]) => g === "Go to")) groups.push(["Go to", []]);
    body = (
      <>
        {!query && recentGroup}
        {groups.map(([g, cmds]) => (
          <Command.Group key={g} heading={g} className={group}>
            {cmds.map((c) => commandRow(c))}
            {g === "Go to" && goCmd && goHits.map((o) => optionRow(goCmd, o))}
          </Command.Group>
        ))}
      </>
    );
  } else if (mode === "arg" && active) {
    const arg = slash!.arg;
    if (active.options) {
      const opts = filterOptions(active.options, arg);
      count = opts.length;
      emptyText = `Nothing matches “${arg.trim()}”.`;
      body = <Command.Group heading={active.title} className={group}>{opts.map((o) => optionRow(active, o))}</Command.Group>;
    } else if (active.capture) {
      const c = active.capture;
      const a = arg.trim();
      const input = c.toText(a);
      const score = a && c.provider ? c.provider.match(input) : 0;
      const primary = !a
        ? c.example ? `e.g. /${active.name} ${c.example}` : `Type after /${active.name}`
        : c.provider ? c.provider.preview(input) : `Open ${c.moduleName}`;
      const secondary = !a
        ? c.fallbackHref ? `Enter opens ${c.moduleName}` : active.description
        : !c.provider ? `${c.moduleName} has no quick capture yet — Enter opens it`
        : score > 0 ? `Enter to create · ${c.provider.label}`
        : `Doesn't look complete${c.example ? ` — try “/${active.name} ${c.example}”` : ""}`;
      count = 1;
      body = (
        <Command.Group heading={a && c.provider ? "Preview — press Enter to confirm" : active.title} className={group}>
          <Command.Item value={`run:${active.id}`} onSelect={() => execute(active, arg)} className={item} disabled={running}>
            <span className={cn(tile, a && c.provider && "text-[var(--accent)] [&_svg]:!text-[var(--accent)]")} aria-hidden>
              {a && c.provider ? <CornerDownLeft /> : active.icon}
            </span>
            <span className="min-w-0 flex-1">
              <span className={cn("block truncate", a ? "text-[var(--fg)]" : "text-[var(--muted)]")}>{primary}</span>
              <span className={cn("block truncate text-xs", a && c.provider && score === 0 ? "text-[var(--warning)]" : "text-[var(--muted)]")}>{secondary}</span>
            </span>
            <span className={selectedKbd} aria-hidden><Kbd>↵</Kbd></span>
          </Command.Item>
        </Command.Group>
      );
    } else {
      count = 1;
      body = <Command.Group heading={active.group} className={group}>{commandRow(active)}</Command.Group>;
    }
  } else if (mode === "search") {
    count = ranked.length + (results ?? []).length;
    body = (
      <>
        {ranked.length > 0 && (
          <Command.Group heading="Capture — press Enter to confirm" className={group}>
            {ranked.map(({ p }) => (
              <Command.Item key={p.id} value={`capture-${p.id}`} onSelect={() => capture(p, text.trim())} className={item} disabled={running}>
                <CornerDownLeft className="size-4 !text-[var(--accent)]" aria-hidden />
                <span className="flex-1">{p.preview(text.trim())}</span>
                <span className="text-xs text-[var(--muted)]">{p.label}</span>
              </Command.Item>
            ))}
          </Command.Group>
        )}
        {(results ?? []).length > 0 && (
          <Command.Group heading="Results" className={group}>
            {results!.map((r) => (
              <Command.Item key={`${r.type}:${r.id}`} value={`r-${r.type}-${r.id}`} className={item}
                onSelect={() => go(`/w/${r.workspace_slug ?? wsSlugById.get(r.workspace_id)}/${r.path}`)}>
                <Icon name={r.icon} className="text-[var(--muted)]" />
                <span className="flex-1 truncate">{r.title}</span>
                <span className="text-xs capitalize text-[var(--muted)]">{r.type.replace("_", " ")}</span>
              </Command.Item>
            ))}
          </Command.Group>
        )}
        {!text && (
          <>
            <Command.Group heading="Commands" className={group}>
              <Command.Item value="hint-slash" onSelect={() => changeText("/")} className={item}>
                <span className={tile} aria-hidden><Slash /></span>
                <span className="flex-1">Type <Kbd>/</Kbd> for commands</span>
                <span className="text-xs text-[var(--muted)]">/task, /theme, /go…</span>
              </Command.Item>
            </Command.Group>
            {recentGroup}
            <Command.Group heading="Go to" className={group}>
              <Command.Item value="today" onSelect={() => go("/today")} className={item}><Sun className="size-4" /> My Day</Command.Item>
              {workspace && <Command.Item value="dash" onSelect={() => go(`/w/${workspace.slug}`)} className={item}><LayoutDashboard className="size-4" /> Dashboard</Command.Item>}
              {workspace && navFor(workspace).map((n) => (
                <Command.Item key={n.key} value={`nav-${n.key}`} onSelect={() => go(n.href)} className={item}><Icon name={n.icon} /> {n.label}</Command.Item>
              ))}
              {workspace && <Command.Item value="settings" onSelect={() => go(`/w/${workspace.slug}/settings`)} className={item}><Settings className="size-4" /> Workspace settings</Command.Item>}
            </Command.Group>
            <Command.Group heading="Workspaces" className={group}>
              {me?.workspaces.map((w) => (
                <Command.Item key={w.id} value={`ws-${w.id}`} onSelect={() => go(`/w/${w.slug}`)} className={item}>
                  <span className="size-3 rounded-sm" style={{ background: w.color }} aria-hidden /> {w.name}
                </Command.Item>
              ))}
            </Command.Group>
          </>
        )}
      </>
    );
  }

  const announced = useDebounced(
    mode === "shortcuts" ? "Keyboard shortcuts"
      : mode === "search" ? (text.trim() ? `${count} ${count === 1 ? "result" : "results"}` : "")
      : `${count} ${count === 1 ? "command" : "commands"}`,
    350,
  );

  return (
    <DialogPrimitive.Root open={open} onOpenChange={setCommandOpen}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className="fixed inset-0 z-50 bg-[var(--overlay)] backdrop-blur-[2px] data-[state=open]:animate-fade-in data-[state=closed]:animate-fade-out" />
        <DialogPrimitive.Content onEscapeKeyDown={onEscape}
          className="fixed left-1/2 top-[12vh] z-50 w-[calc(100vw-2rem)] max-w-xl -translate-x-1/2 overflow-hidden rounded-[var(--radius-xl)] border border-[var(--border)] bg-[var(--surface)] shadow-[var(--shadow-lg)] data-[state=open]:animate-palette-in data-[state=closed]:animate-palette-out">
          <DialogPrimitive.Title className="sr-only">Command palette</DialogPrimitive.Title>
          <DialogPrimitive.Description className="sr-only">Search, navigate, or type something to capture it. Type / for commands.</DialogPrimitive.Description>
          <Command shouldFilter={false} loop label="Command palette">
            <div className="flex items-center border-b border-[var(--border)]">
              {slash && (
                <span className="ml-3 inline-flex shrink-0 items-center rounded-[var(--radius-sm)] bg-[var(--accent-soft)] px-1.5 py-0.5 text-[11px] font-semibold text-[var(--accent-strong)] motion-safe:animate-pop-in">
                  Command
                </span>
              )}
              <Command.Input ref={inputRef} value={text} autoFocus aria-label="Search, capture or type / for commands"
                onValueChange={(v) => { setText(v); if (view !== "main") setView("main"); }}
                onKeyDown={onInputKey}
                placeholder={workspace ? "Search, capture (“Call bank tomorrow”, “₹450 lunch”) or type / for commands" : "Search, or type / for commands"}
                className="h-12 w-full min-w-0 flex-1 bg-transparent px-3 text-sm outline-none placeholder:text-[var(--muted)]" />
            </div>
            {mode === "arg" && active && (
              <div className="flex items-center gap-2 border-b border-[var(--border)] bg-[var(--surface-2)] px-4 py-1.5 text-xs text-[var(--muted)] motion-safe:animate-fade-in">
                <span className="[&_svg]:size-3.5" aria-hidden>{active.icon}</span>
                <span className="font-medium text-[var(--fg)]">/{active.name}</span>
                {active.argHint && <span className="truncate font-mono">{active.argHint}</span>}
                <span className="ml-auto hidden truncate sm:inline">{active.title}</span>
              </div>
            )}
            {mode === "shortcuts" ? (
              <Shortcuts onBack={() => { setView("main"); focusInput(); }} />
            ) : (
              <Command.List ref={listRef} className="max-h-[min(60vh,28rem)] overflow-y-auto p-1">
                <Command.Empty className="p-4 text-center text-sm text-[var(--muted)]">{emptyText}</Command.Empty>
                <div key={mode} className="motion-safe:animate-fade-in">{body}</div>
              </Command.List>
            )}
            <div className="flex items-center gap-3 border-t border-[var(--border)] px-3 py-2 text-[11px] text-[var(--muted)]">
              {mode === "search" ? (
                <button type="button" onClick={() => changeText("/")}
                  className="inline-flex items-center gap-1 rounded-[var(--radius-sm)] hover:text-[var(--fg)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]">
                  Type <Kbd>/</Kbd> for commands
                </button>
              ) : mode === "shortcuts" ? (
                <span className="inline-flex items-center gap-1"><Kbd>Esc</Kbd> back</span>
              ) : (
                <span className="inline-flex items-center gap-1"><Kbd>Tab</Kbd> complete</span>
              )}
              <span className="ml-auto hidden items-center gap-3 sm:inline-flex" aria-hidden>
                <span className="inline-flex items-center gap-1"><Kbd>↑</Kbd><Kbd>↓</Kbd> move</span>
                <span className="inline-flex items-center gap-1"><Kbd>↵</Kbd> {mode === "list" ? "select" : "run"}</span>
                <span className="inline-flex items-center gap-1"><Kbd>Esc</Kbd> {mode === "search" ? "close" : "back"}</span>
              </span>
            </div>
            <LiveRegion message={announced} />
          </Command>
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}

function Shortcuts({ onBack }: { onBack: () => void }) {
  const mod = typeof navigator !== "undefined" && /mac|iphone|ipad/i.test(navigator.userAgent) ? "⌘" : "Ctrl";
  const rows: [string[], string][] = [
    [[mod, "K"], "Open or close the command palette"],
    [["/"], "Slash commands (in the palette)"],
    [["Tab"], "Complete the highlighted command"],
    [["↑", "↓"], "Move through results"],
    [["↵"], "Run / confirm"],
    [["Esc"], "Back out of a command, then close"],
    [[mod, "Alt", "N"], "New note (in Notes)"],
    [[mod, "Alt", "1–3"], "Heading 1–3 (in the note editor)"],
  ];
  return (
    <div className="max-h-[min(60vh,28rem)] overflow-y-auto p-3 motion-safe:animate-fade-in">
      <div className="mb-2 flex items-center gap-2">
        <button type="button" onClick={onBack} aria-label="Back to commands"
          className="rounded-[var(--radius-sm)] p-1 text-[var(--muted)] hover:bg-[var(--surface-2)] hover:text-[var(--fg)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]">
          <ArrowLeft className="size-4" />
        </button>
        <h2 className="text-sm font-semibold">Keyboard shortcuts</h2>
      </div>
      <dl className="grid gap-1">
        {rows.map(([keys, label]) => (
          <div key={label} className="flex items-center justify-between gap-3 rounded-[var(--radius-md)] px-2 py-1.5 text-sm text-[var(--fg-2)]">
            <dt>{label}</dt>
            <dd className="flex shrink-0 items-center gap-1">{keys.map((k) => <Kbd key={k}>{k}</Kbd>)}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}
