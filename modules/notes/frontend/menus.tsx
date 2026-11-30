"use client";
/** Editor overlays: slash command menu, selection toolbar, link editor, block handles, shortcut help. */
import * as React from "react";
import { createPortal } from "react-dom";
import { useEditorState, type Editor } from "@tiptap/react";
import {
  ArrowDown, ArrowUp, Bold, ChevronDown, Code, Code2, Copy, GripVertical, Heading1, Heading2, Heading3, Highlighter,
  Italic, Keyboard, Lightbulb, Link2, List, ListCollapse, ListOrdered, ListTodo, Minus, Plus, Quote, Strikethrough,
  Trash2, Type, Underline, type LucideIcon,
} from "lucide-react";
import { Kbd, Popover, PopoverContent, PopoverTrigger, cn } from "@aayama/ui";
import { toast } from "@aayama/sdk";
import {
  BLOCK_TYPES, SAFE_URL, activeBlock, applyBlock, deleteBlockAt, duplicateBlock, filterBlocks, moveBlock,
  type BlockKey, type BlockType,
} from "./extensions";

export type KeyHandler = (e: KeyboardEvent) => boolean;

export const BLOCK_ICONS: Record<BlockKey, LucideIcon> = {
  text: Type, h1: Heading1, h2: Heading2, h3: Heading3, bullet: List, numbered: ListOrdered, todo: ListTodo,
  toggle: ListCollapse, quote: Quote, callout: Lightbulb, code: Code2, divider: Minus,
};

// ------------------------------------------------------------------ helpers
const isMac = () => typeof navigator !== "undefined" && /Mac|iPhone|iPad/i.test(navigator.platform || navigator.userAgent);

/** "Mod+Shift+8" → "Ctrl Shift 8" / "⌘ ⇧ 8" as separate keys. */
export function keysFor(combo: string): string[] {
  const mac = isMac();
  return combo.split("+").map((k) => {
    if (k === "Mod") return mac ? "⌘" : "Ctrl";
    if (k === "Alt") return mac ? "⌥" : "Alt";
    if (k === "Shift") return mac ? "⇧" : "Shift";
    return k;
  });
}

function Keys({ combo }: { combo: string }) {
  return <span className="inline-flex shrink-0 gap-0.5">{keysFor(combo).map((k, i) => <Kbd key={i}>{k}</Kbd>)}</span>;
}

/** Re-render while `active` whenever the page scrolls/resizes, so fixed overlays follow the text. */
function useViewportTick(active: boolean) {
  const [, setTick] = React.useState(0);
  React.useEffect(() => {
    if (!active) return;
    const bump = () => setTick((n) => n + 1);
    window.addEventListener("scroll", bump, true);
    window.addEventListener("resize", bump);
    return () => { window.removeEventListener("scroll", bump, true); window.removeEventListener("resize", bump); };
  }, [active]);
}

/** Measure an overlay so it can be clamped to the viewport / flipped above the anchor. */
function useSize<T extends HTMLElement>() {
  const [size, setSize] = React.useState({ w: 0, h: 0 });
  const observer = React.useRef<ResizeObserver | null>(null);
  const ref = React.useCallback((el: T | null) => {
    observer.current?.disconnect();
    observer.current = null;
    if (!el) return;
    const measure = () => {
      const w = Math.round(el.offsetWidth), h = Math.round(el.offsetHeight);
      setSize((s) => (s.w === w && s.h === h ? s : { w, h }));
    };
    measure();
    if (typeof ResizeObserver !== "undefined") {
      observer.current = new ResizeObserver(measure);
      observer.current.observe(el);
    }
  }, []);
  return [ref, size] as const;
}

type Rect = { top: number; bottom: number; left: number };

function placeBelow(anchor: Rect, size: { w: number; h: number }) {
  const vw = window.innerWidth, vh = window.innerHeight;
  const left = Math.max(8, Math.min(anchor.left, vw - size.w - 8));
  const below = anchor.bottom + 6;
  const top = below + size.h > vh - 8 && anchor.top - size.h - 6 > 8 ? anchor.top - size.h - 6 : below;
  return { left, top };
}

function placeAbove(anchor: Rect, end: Rect, size: { w: number; h: number }) {
  const vw = window.innerWidth;
  const left = Math.max(8, Math.min(anchor.left, vw - size.w - 8));
  const above = anchor.top - size.h - 8;
  return { left, top: above > 8 ? above : end.bottom + 8 };
}

function safeCoords(editor: Editor, pos: number): Rect | null {
  try {
    const c = editor.view.coordsAtPos(Math.min(pos, editor.state.doc.content.size));
    return { top: c.top, bottom: c.bottom, left: c.left };
  } catch {
    return null;
  }
}

/** The editor view only exists once EditorContent has mounted; reading it earlier throws. */
function viewDom(editor: Editor): HTMLElement | null {
  try { return editor.view.dom; } catch { return null; }
}
function viewHasFocus(editor: Editor): boolean {
  try { return editor.view.hasFocus(); } catch { return false; }
}

const menuSurface = "rounded-lg border border-[var(--border)] bg-[var(--surface)] shadow-[var(--shadow-lg)]";
const itemBase = "flex w-full items-center gap-2.5 rounded-md px-2 py-1.5 text-left text-sm outline-none";

function BlockIcon({ k, large }: { k: BlockKey; large?: boolean }) {
  const Icon = BLOCK_ICONS[k];
  return (
    <span className={cn("grid shrink-0 place-items-center rounded-md border border-[var(--border)] bg-[var(--surface)] text-[var(--fg-2)]", large ? "size-9" : "size-6")}>
      <Icon className={large ? "size-4" : "size-3.5"} aria-hidden />
    </span>
  );
}

// ------------------------------------------------------------------ slash command menu
export function SlashMenu({ editor, keyHandler }: { editor: Editor; keyHandler: React.RefObject<KeyHandler | null> }) {
  const listId = React.useId();
  const match = useEditorState({
    editor,
    selector: ({ editor: e }) => {
      if (!e.isEditable) return null;
      const { selection } = e.state;
      if (!selection.empty) return null;
      const { $from } = selection;
      const parent = $from.parent;
      if (!parent.isTextblock || parent.type.spec.code) return null;
      const before = parent.textBetween(Math.max(0, $from.parentOffset - 40), $from.parentOffset, undefined, "￼");
      const m = /(?:^|\s)\/([\p{L}\p{N}-]{0,20})$/u.exec(before);
      if (!m) return null;
      const query = m[1]!;
      return { query, from: $from.pos - query.length - 1, to: $from.pos };
    },
  });
  const [dismissed, setDismissed] = React.useState<number | null>(null);
  const [active, setActive] = React.useState(0);
  const items = React.useMemo(() => filterBlocks(match?.query ?? ""), [match?.query]);
  const open = !!match && match.from !== dismissed && (items.length > 0 || match.query.length < 4);
  const [ref, size] = useSize<HTMLDivElement>();
  useViewportTick(open);

  React.useEffect(() => { if (!match) setDismissed(null); }, [match]);
  React.useEffect(() => { setActive(0); }, [match?.query]);

  const choose = React.useCallback((b: BlockType) => {
    if (!match) return;
    editor.chain().focus().deleteRange({ from: match.from, to: match.to }).run();
    applyBlock(editor, b.key);
  }, [editor, match]);

  React.useEffect(() => {
    if (!open || !match) { keyHandler.current = null; return; }
    keyHandler.current = (e) => {
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        if (items.length) setActive((i) => (i + (e.key === "ArrowDown" ? 1 : -1) + items.length) % items.length);
        return true;
      }
      if (e.key === "Enter" || e.key === "Tab") {
        const item = items[active];
        if (!item) { setDismissed(match.from); return false; }
        choose(item);
        return true;
      }
      if (e.key === "Escape") { setDismissed(match.from); return true; }
      return false;
    };
    return () => { keyHandler.current = null; };
  }, [open, match, items, active, choose, keyHandler]);

  // the editor keeps focus; expose the menu to assistive tech through aria-activedescendant
  React.useEffect(() => {
    const dom = viewDom(editor);
    if (!dom) return;
    if (!open) { dom.removeAttribute("aria-controls"); dom.removeAttribute("aria-activedescendant"); return; }
    dom.setAttribute("aria-controls", listId);
    if (items[active]) dom.setAttribute("aria-activedescendant", `${listId}-${items[active].key}`);
    else dom.removeAttribute("aria-activedescendant");
  }, [open, active, items, listId, editor]);

  React.useEffect(() => {
    document.getElementById(`${listId}-${items[active]?.key}`)?.scrollIntoView({ block: "nearest" });
  }, [active, items, listId]);

  if (!open || !match) return null;
  const anchor = safeCoords(editor, match.from);
  if (!anchor) return null;
  const pos = placeBelow(anchor, size);
  return createPortal(
    <div ref={ref} style={{ position: "fixed", top: pos.top, left: pos.left }} onMouseDown={(e) => e.preventDefault()}
      className={cn(menuSurface, "z-50 w-72 max-w-[calc(100vw-16px)] overflow-hidden")}>
      <p className="border-b border-[var(--border)] px-3 py-1.5 text-xs text-[var(--muted)]">
        {match.query ? <>Blocks matching “{match.query}”</> : "Basic blocks"}
      </p>
      <div id={listId} role="listbox" aria-label="Insert block" className="max-h-72 overflow-y-auto p-1">
        {items.length === 0 && <p className="px-2 py-3 text-sm text-[var(--muted)]">No results</p>}
        {items.map((b, i) => (
          <div key={b.key} id={`${listId}-${b.key}`} role="option" aria-selected={i === active}
            onMouseMove={() => i !== active && setActive(i)} onClick={() => choose(b)}
            className={cn(itemBase, "cursor-pointer", i === active && "bg-[var(--surface-2)]")}>
            <BlockIcon k={b.key} large />
            <span className="min-w-0 flex-1">
              <span className="block font-medium">{b.label}</span>
              <span className="block truncate text-xs text-[var(--muted)]">{b.description}</span>
            </span>
            {b.shortcut && <span className="hidden text-[10px] text-[var(--muted)] sm:inline">{keysFor(b.shortcut).join(" ")}</span>}
          </div>
        ))}
      </div>
      <p className="border-t border-[var(--border)] px-3 py-1.5 text-[11px] text-[var(--muted)]">↑↓ to navigate · Enter to insert · Esc to close</p>
    </div>,
    document.body,
  );
}

// ------------------------------------------------------------------ selection toolbar
export function BubbleToolbar({ editor, onLink }: { editor: Editor; onLink: () => void }) {
  const s = useEditorState({
    editor,
    selector: ({ editor: e }) => {
      const sel = e.state.selection;
      const isNode = !!(sel as { node?: unknown }).node;
      return {
        show: e.isEditable && !sel.empty && !isNode && !e.isActive("codeBlock") && viewHasFocus(e),
        from: sel.from, to: sel.to,
        bold: e.isActive("bold"), italic: e.isActive("italic"), underline: e.isActive("underline"), strike: e.isActive("strike"),
        code: e.isActive("code"), highlight: e.isActive("highlight"), link: e.isActive("link"),
        block: activeBlock(e), inSummary: e.isActive("detailsSummary"),
      };
    },
  });
  const [pointerDown, setPointerDown] = React.useState(false);
  const [turnOpen, setTurnOpen] = React.useState(false);
  const [ref, size] = useSize<HTMLDivElement>();
  const show = !!s?.show && !pointerDown;
  useViewportTick(show);

  React.useEffect(() => {
    const dom = viewDom(editor);
    if (!dom) return;
    const down = () => setPointerDown(true);
    const up = () => setPointerDown(false);
    dom.addEventListener("mousedown", down);
    document.addEventListener("mouseup", up);
    return () => { dom.removeEventListener("mousedown", down); document.removeEventListener("mouseup", up); };
  }, [editor]);
  React.useEffect(() => { if (!show) setTurnOpen(false); }, [show]);

  if (!show || !s) return null;
  const start = safeCoords(editor, s.from);
  const end = safeCoords(editor, s.to);
  if (!start || !end) return null;
  const pos = placeAbove(start, end, size);
  const marks: { label: string; combo: string; icon: LucideIcon; active: boolean; run: () => void }[] = [
    { label: "Bold", combo: "Mod+B", icon: Bold, active: s.bold, run: () => editor.chain().focus().toggleBold().run() },
    { label: "Italic", combo: "Mod+I", icon: Italic, active: s.italic, run: () => editor.chain().focus().toggleItalic().run() },
    { label: "Underline", combo: "Mod+U", icon: Underline, active: s.underline, run: () => editor.chain().focus().toggleUnderline().run() },
    { label: "Strikethrough", combo: "Mod+Shift+S", icon: Strikethrough, active: s.strike, run: () => editor.chain().focus().toggleStrike().run() },
    { label: "Inline code", combo: "Mod+E", icon: Code, active: s.code, run: () => editor.chain().focus().toggleCode().run() },
    { label: "Highlight", combo: "Mod+Shift+H", icon: Highlighter, active: s.highlight, run: () => editor.chain().focus().toggleHighlight().run() },
    { label: "Link", combo: "Mod+K", icon: Link2, active: s.link, run: onLink },
  ];
  const current = BLOCK_TYPES.find((b) => b.key === s.block)!;
  const btn = "inline-flex h-8 items-center justify-center rounded-md text-[var(--fg-2)] hover:bg-[var(--surface-2)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)] [&_svg]:size-4";
  return createPortal(
    <div ref={ref} role="toolbar" aria-label="Text formatting" onMouseDown={(e) => e.preventDefault()}
      style={{ position: "fixed", top: pos.top, left: pos.left }}
      className={cn(menuSurface, "z-50 flex max-w-[calc(100vw-16px)] items-center gap-0.5 p-1")}>
      {!s.inSummary && (
        <div className="relative">
          <button type="button" className={cn(btn, "gap-1 px-2 text-sm")} aria-haspopup="menu" aria-expanded={turnOpen}
            title="Turn into" onClick={() => setTurnOpen((o) => !o)}>
            <span className="max-w-24 truncate">{current.label}</span><ChevronDown className="!size-3.5" />
          </button>
          {turnOpen && (
            <div role="menu" aria-label="Turn into" className={cn(menuSurface, "absolute left-0 top-full mt-1 max-h-72 w-52 overflow-y-auto p-1")}>
              <p className="px-2 py-1 text-xs text-[var(--muted)]">Turn into</p>
              {BLOCK_TYPES.filter((b) => b.convertible).map((b) => (
                <button key={b.key} type="button" role="menuitemradio" aria-checked={b.key === s.block}
                  onClick={() => { applyBlock(editor, b.key); setTurnOpen(false); }}
                  className={cn(itemBase, "hover:bg-[var(--surface-2)]", b.key === s.block && "text-[var(--accent-strong)]")}>
                  <BlockIcon k={b.key} /> {b.label}
                </button>
              ))}
            </div>
          )}
        </div>
      )}
      {!s.inSummary && <span className="mx-0.5 h-5 w-px bg-[var(--border)]" aria-hidden />}
      {marks.map((m) => (
        <button key={m.label} type="button" aria-label={m.label} aria-pressed={m.active} title={`${m.label} (${keysFor(m.combo).join("+")})`}
          onClick={m.run} className={cn(btn, "w-8", m.active && "bg-[var(--accent-soft)] text-[var(--accent-strong)]")}>
          <m.icon />
        </button>
      ))}
    </div>,
    document.body,
  );
}

// ------------------------------------------------------------------ link editor (Ctrl/Cmd+K)
export interface LinkTarget { from: number; to: number; href: string }

export function LinkEditor({ editor, target, onClose }: { editor: Editor; target: LinkTarget; onClose: () => void }) {
  const [value, setValue] = React.useState(target.href);
  const [ref, size] = useSize<HTMLFormElement>();
  useViewportTick(true);
  const close = (refocus: boolean) => { onClose(); if (refocus) editor.commands.focus(); };
  const apply = () => {
    let url = value.trim();
    const chain = () => editor.chain().focus().setTextSelection({ from: target.from, to: target.to });
    if (!url) { chain().extendMarkRange("link").unsetLink().run(); onClose(); return; }
    if (!/^[a-z][a-z0-9+.-]*:/i.test(url)) url = url.includes("@") && !url.includes("/") ? `mailto:${url}` : `https://${url}`;
    if (!SAFE_URL.test(url)) { toast.error("Links must start with http://, https:// or mailto:"); return; }
    if (target.from === target.to && !editor.isActive("link")) {
      chain().insertContent({ type: "text", text: url, marks: [{ type: "link", attrs: { href: url } }] }).run();
    } else {
      chain().extendMarkRange("link").setLink({ href: url }).run();
    }
    onClose();
  };
  const start = safeCoords(editor, target.from);
  if (!start) return null;
  const pos = placeBelow(start, size);
  return createPortal(
    <form ref={ref} role="dialog" aria-label="Edit link" style={{ position: "fixed", top: pos.top, left: pos.left }}
      className={cn(menuSurface, "z-50 flex w-80 max-w-[calc(100vw-16px)] items-center gap-1 p-1.5")}
      onSubmit={(e) => { e.preventDefault(); apply(); }}
      onKeyDown={(e) => { if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); close(true); } }}>
      <Link2 className="ml-1 size-4 shrink-0 text-[var(--muted)]" aria-hidden />
      <label htmlFor="note-link-url" className="sr-only">Link address</label>
      <input id="note-link-url" autoFocus value={value} onChange={(e) => setValue(e.target.value)} placeholder="Paste a link…"
        onBlur={(e) => { if (!e.currentTarget.form?.contains(e.relatedTarget as Node | null)) close(false); }}
        className="h-8 min-w-0 flex-1 bg-transparent px-1 text-sm focus-visible:outline-none" />
      {target.href && (
        <button type="button" className="rounded-md px-2 py-1 text-xs text-[var(--danger)] hover:bg-[var(--surface-2)]"
          onClick={() => { setValue(""); editor.chain().focus().setTextSelection({ from: target.from, to: target.to }).extendMarkRange("link").unsetLink().run(); onClose(); }}>
          Remove
        </button>
      )}
      <button type="submit" className="rounded-md bg-[var(--accent)] px-2.5 py-1 text-xs font-medium text-[var(--accent-fg)] hover:bg-[var(--accent-hover)]">Apply</button>
    </form>,
    document.body,
  );
}

// ------------------------------------------------------------------ block hover handles (+ and drag)
function firstTextblockPos(editor: Editor, pos: number): number | null {
  const node = editor.state.doc.nodeAt(pos);
  if (!node) return null;
  if (node.isTextblock) return pos;
  let found: number | null = null;
  node.descendants((child, offset) => {
    if (found !== null) return false;
    if (child.isTextblock) { found = pos + 1 + offset; return false; }
    return true;
  });
  return found;
}

export function BlockHandles({ editor, container }: { editor: Editor; container: React.RefObject<HTMLDivElement | null> }) {
  const [hover, setHover] = React.useState<{ pos: number; top: number } | null>(null);
  const [menuOpen, setMenuOpen] = React.useState(false);
  const [turnInto, setTurnInto] = React.useState(false);
  const frozen = React.useRef(false);
  frozen.current = menuOpen;

  React.useEffect(() => {
    const el = container.current;
    if (!el) return;
    let raf = 0;
    const find = (y: number) => {
      const box = el.getBoundingClientRect();
      const view = editor.view;
      let hit: { pos: number; top: number } | null = null;
      editor.state.doc.forEach((node, offset) => {
        if (hit) return;
        const dom = view.nodeDOM(offset);
        if (!(dom instanceof HTMLElement)) return;
        const r = dom.getBoundingClientRect();
        if (y < r.top - 6 || y > r.bottom + 6) return;
        const tb = firstTextblockPos(editor, offset);
        let center = r.top + Math.min(r.height, 24) / 2;
        if (tb !== null) {
          const c = safeCoords(editor, tb + 1);
          if (c) center = (c.top + c.bottom) / 2;
        }
        hit = { pos: offset, top: center - box.top - 12 };
      });
      return hit;
    };
    const onMove = (e: MouseEvent) => {
      if (frozen.current) return;
      cancelAnimationFrame(raf);
      const y = e.clientY;
      raf = requestAnimationFrame(() => setHover(find(y)));
    };
    const onLeave = () => { if (!frozen.current) { cancelAnimationFrame(raf); setHover(null); } };
    el.addEventListener("mousemove", onMove);
    el.addEventListener("mouseleave", onLeave);
    return () => { cancelAnimationFrame(raf); el.removeEventListener("mousemove", onMove); el.removeEventListener("mouseleave", onLeave); };
  }, [container, editor]);

  // positions shift when the document changes; drop the stale handle
  React.useEffect(() => {
    const reset = () => { if (!frozen.current) setHover(null); };
    editor.on("update", reset);
    return () => { editor.off("update", reset); };
  }, [editor]);

  if (!hover || !editor.isEditable) return null;
  const node = editor.state.doc.nodeAt(hover.pos);
  if (!node) return null;
  const pos = hover.pos;

  const addBelow = () => {
    if (node.type.name === "paragraph" && node.content.size === 0) {
      editor.chain().focus().setTextSelection(pos + 1).insertContent("/").run();
    } else {
      const at = pos + node.nodeSize;
      editor.chain().focus().insertContentAt(at, { type: "paragraph", content: [{ type: "text", text: "/" }] }).setTextSelection(at + 2).run();
    }
  };
  const selectInto = () => {
    const tb = firstTextblockPos(editor, pos);
    if (tb !== null) editor.chain().focus().setTextSelection(tb + 1).run();
    else editor.chain().focus().setNodeSelection(pos).run();
  };
  const act = (fn: () => void) => { fn(); setMenuOpen(false); setTurnInto(false); };
  const menuKeys = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const items = Array.from(e.currentTarget.querySelectorAll<HTMLElement>("[role^=menuitem]"));
    const i = items.indexOf(document.activeElement as HTMLElement);
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      items[(i + (e.key === "ArrowDown" ? 1 : -1) + items.length) % items.length]?.focus();
    }
  };
  const handleBtn = "grid size-6 place-items-center rounded text-[var(--muted)] hover:bg-[var(--surface-2)] hover:text-[var(--fg)] [&_svg]:size-4";

  return (
    <div className="absolute left-0 z-10 hidden items-center gap-0.5 md:flex" style={{ top: hover.top }}>
      <button type="button" tabIndex={-1} className={handleBtn} aria-label="Add a block below" title="Add a block below" onClick={addBelow}>
        <Plus />
      </button>
      <Popover open={menuOpen} onOpenChange={(o) => { setMenuOpen(o); if (!o) setTurnInto(false); }}>
        <PopoverTrigger asChild>
          <div role="button" tabIndex={-1} draggable aria-label="Drag to move · click for block options" title="Drag to move · click for options"
            className={cn(handleBtn, "cursor-grab active:cursor-grabbing")}
            onDragStart={(e) => {
              editor.commands.setNodeSelection(pos);
              editor.view.dragging = { slice: editor.state.selection.content(), move: true };
              e.dataTransfer.effectAllowed = "move";
              e.dataTransfer.setData("text/plain", node.textContent);
              const dom = editor.view.nodeDOM(pos);
              if (dom instanceof HTMLElement) e.dataTransfer.setDragImage(dom, 0, 0);
            }}
            onDragEnd={() => { editor.view.dragging = null; setHover(null); }}>
            <GripVertical />
          </div>
        </PopoverTrigger>
        <PopoverContent side="left" align="start" className="w-56 p-1"
          onCloseAutoFocus={(e) => { e.preventDefault(); editor.commands.focus(); }}>
          <div role="menu" aria-label="Block options" onKeyDown={menuKeys}>
            {turnInto ? (
              <>
                <p className="px-2 py-1 text-xs text-[var(--muted)]">Turn into</p>
                {BLOCK_TYPES.filter((b) => b.convertible).map((b, i) => (
                  <button key={b.key} type="button" role="menuitem" autoFocus={i === 0} className={cn(itemBase, "hover:bg-[var(--surface-2)] focus-visible:bg-[var(--surface-2)]")}
                    onClick={() => act(() => { selectInto(); applyBlock(editor, b.key); })}>
                    <BlockIcon k={b.key} /> {b.label}
                  </button>
                ))}
              </>
            ) : (
              <>
                {node.type.name !== "horizontalRule" && (
                  <button type="button" role="menuitem" autoFocus className={cn(itemBase, "hover:bg-[var(--surface-2)] focus-visible:bg-[var(--surface-2)]")}
                    onClick={() => setTurnInto(true)}>
                    <Type className="size-4" aria-hidden /> <span className="flex-1">Turn into</span>
                  </button>
                )}
                {([
                  { label: "Duplicate", combo: "Mod+D", icon: Copy, run: () => { editor.chain().focus().setNodeSelection(pos).run(); duplicateBlock(editor); } },
                  { label: "Move up", combo: "Mod+Shift+↑", icon: ArrowUp, run: () => { editor.chain().focus().setNodeSelection(pos).run(); moveBlock(editor, -1); } },
                  { label: "Move down", combo: "Mod+Shift+↓", icon: ArrowDown, run: () => { editor.chain().focus().setNodeSelection(pos).run(); moveBlock(editor, 1); } },
                ] as const).map((it) => (
                  <button key={it.label} type="button" role="menuitem" className={cn(itemBase, "hover:bg-[var(--surface-2)] focus-visible:bg-[var(--surface-2)]")}
                    onClick={() => act(it.run)}>
                    <it.icon className="size-4" aria-hidden /> <span className="flex-1">{it.label}</span>
                    <span className="text-[10px] text-[var(--muted)]">{keysFor(it.combo).join(" ")}</span>
                  </button>
                ))}
                <button type="button" role="menuitem" className={cn(itemBase, "text-[var(--danger)] hover:bg-[var(--danger-soft)] focus-visible:bg-[var(--danger-soft)]")}
                  onClick={() => act(() => deleteBlockAt(editor, pos))}>
                  <Trash2 className="size-4" aria-hidden /> Delete
                </button>
              </>
            )}
          </div>
        </PopoverContent>
      </Popover>
    </div>
  );
}

// ------------------------------------------------------------------ keyboard shortcut help
const SHORTCUTS: { group: string; items: [string, string][] }[] = [
  { group: "Text", items: [
    ["Bold", "Mod+B"], ["Italic", "Mod+I"], ["Underline", "Mod+U"], ["Strikethrough", "Mod+Shift+S"],
    ["Inline code", "Mod+E"], ["Highlight", "Mod+Shift+H"], ["Link", "Mod+K"],
  ] },
  { group: "Blocks", items: [
    ["Text", "Mod+Alt+0"], ["Heading 1 / 2 / 3", "Mod+Alt+1–3"], ["Numbered list", "Mod+Shift+7"], ["Bulleted list", "Mod+Shift+8"],
    ["To-do list", "Mod+Shift+9"], ["Check / uncheck to-do", "Mod+Enter"], ["Indent / outdent list item", "Tab / Shift+Tab"],
    ["Move block up / down", "Mod+Shift+↑/↓"], ["Duplicate block", "Mod+D"], ["Select block", "Esc"], ["Insert block", "/"],
  ] },
  { group: "Markdown", items: [
    ["Heading 1 / 2 / 3", "# / ## / ###"], ["Bulleted list", "- or *"], ["Numbered list", "1."], ["To-do", "[] or [ ]"],
    ["Quote", ">"], ["Code block", "```"], ["Divider", "---"], ["Bold / italic", "**text** / *text*"],
    ["Code / strike / highlight", "`code` / ~~text~~ / ==text=="],
  ] },
  { group: "General", items: [["Undo / redo", "Mod+Z / Mod+Shift+Z"], ["New page", "Mod+Alt+N"], ["This help", "Mod+/"]] },
];

const literal = (combo: string) => combo.replace(/Mod/g, isMac() ? "⌘" : "Ctrl").replace(/Alt/g, isMac() ? "⌥" : "Alt").replace(/Shift/g, isMac() ? "⇧" : "Shift");

export function ShortcutHelp({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      <PopoverTrigger asChild>
        <button type="button" aria-label="Keyboard shortcuts" title={`Keyboard shortcuts (${literal("Mod+/")})`}
          className="grid size-8 place-items-center rounded-md text-[var(--muted)] hover:bg-[var(--surface-2)] hover:text-[var(--fg)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]">
          <Keyboard className="size-4" />
        </button>
      </PopoverTrigger>
      <PopoverContent align="end" className="max-h-[70vh] w-[min(22rem,calc(100vw-16px))] overflow-y-auto p-3">
        <h2 className="mb-2 text-sm font-semibold">Keyboard shortcuts</h2>
        {SHORTCUTS.map((g) => (
          <section key={g.group} className="mb-3 last:mb-0" aria-label={g.group}>
            <h3 className="mb-1 text-xs font-medium uppercase tracking-wide text-[var(--muted)]">{g.group}</h3>
            <dl className="grid gap-1 text-sm">
              {g.items.map(([label, combo]) => (
                <div key={label} className="flex items-center justify-between gap-3">
                  <dt className="text-[var(--fg-2)]">{label}</dt>
                  <dd>{combo.includes("+") && !combo.includes(" ") ? <Keys combo={combo} /> : <Kbd>{literal(combo)}</Kbd>}</dd>
                </div>
              ))}
            </dl>
          </section>
        ))}
      </PopoverContent>
    </Popover>
  );
}
