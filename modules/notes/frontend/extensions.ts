/**
 * Editor schema + behaviour for notes. Every node/mark here must be mirrored in the backend allow-list
 * (modules/notes/backend/domain.py) — the server rejects anything else.
 */
import { Extension, Mark, Node, markInputRule, markPasteRule, mergeAttributes, type Editor } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import { TaskItem, TaskList } from "@tiptap/extension-list";
import { Placeholder } from "@tiptap/extensions";

export const SAFE_URL = /^(https?:\/\/|mailto:)/i;

declare module "@tiptap/core" {
  interface Commands<ReturnType> {
    highlight: { toggleHighlight: () => ReturnType };
    callout: { toggleCallout: () => ReturnType };
  }
}

// ------------------------------------------------------------------ highlight mark (<mark>, no colour attrs)
export const Highlight = Mark.create({
  name: "highlight",
  parseHTML: () => [{ tag: "mark" }],
  renderHTML: ({ HTMLAttributes }) => ["mark", mergeAttributes(HTMLAttributes), 0],
  addCommands() {
    return { toggleHighlight: () => ({ commands }) => commands.toggleMark(this.name) };
  },
  addKeyboardShortcuts() {
    return { "Mod-Shift-h": () => this.editor.commands.toggleHighlight() };
  },
  addInputRules() {
    return [markInputRule({ find: /(?:^|\s)(==(?!\s+==)((?:[^=]+))==(?!\s+==))$/, type: this.type })];
  },
  addPasteRules() {
    return [markPasteRule({ find: /(?:^|\s)(==(?!\s+==)((?:[^=]+))==(?!\s+==))/g, type: this.type })];
  },
});

// ------------------------------------------------------------------ callout (tinted box holding blocks)
export const Callout = Node.create({
  name: "callout",
  group: "block",
  content: "block+",
  defining: true,
  parseHTML: () => [{ tag: 'div[data-type="callout"]' }],
  renderHTML: ({ HTMLAttributes }) => ["div", mergeAttributes(HTMLAttributes, { "data-type": "callout", role: "note" }), 0],
  addCommands() {
    return { toggleCallout: () => ({ commands }) => commands.toggleWrap(this.name) };
  },
});

// ------------------------------------------------------------------ toggle block (details / summary / content)
const CHEVRON = '<svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="m9 18 6-6-6-6"/></svg>';

export const DetailsSummary = Node.create({
  name: "detailsSummary",
  content: "inline*",
  defining: true,
  isolating: true,
  parseHTML: () => [{ tag: 'div[data-type="details-summary"]' }],
  renderHTML: ({ HTMLAttributes }) => ["div", mergeAttributes(HTMLAttributes, { "data-type": "details-summary" }), 0],
});

export const DetailsContent = Node.create({
  name: "detailsContent",
  content: "block+",
  defining: true,
  isolating: true,
  parseHTML: () => [{ tag: 'div[data-type="details-content"]' }],
  renderHTML: ({ HTMLAttributes }) => ["div", mergeAttributes(HTMLAttributes, { "data-type": "details-content" }), 0],
});

export const Details = Node.create({
  name: "details",
  group: "block",
  content: "detailsSummary detailsContent",
  defining: true,
  addAttributes() {
    return {
      open: {
        default: true,
        parseHTML: (el) => el.getAttribute("data-open") !== "false",
        renderHTML: (attrs) => ({ "data-open": attrs.open ? "true" : "false" }),
      },
    };
  },
  parseHTML: () => [{ tag: 'div[data-type="details"]' }],
  renderHTML: ({ HTMLAttributes }) => ["div", mergeAttributes(HTMLAttributes, { "data-type": "details" }), 0],
  addNodeView() {
    return ({ node: initial, getPos, editor }) => {
      let node = initial;
      const dom = document.createElement("div");
      dom.dataset.type = "details";
      const btn = document.createElement("button");
      btn.type = "button";
      btn.contentEditable = "false";
      btn.className = "note-toggle-btn";
      btn.innerHTML = CHEVRON;
      const body = document.createElement("div");
      body.className = "note-toggle-body";
      dom.append(btn, body);
      const sync = (open: boolean) => {
        dom.dataset.open = String(open);
        btn.setAttribute("aria-expanded", String(open));
        btn.setAttribute("aria-label", open ? "Collapse toggle" : "Expand toggle");
      };
      sync(node.attrs.open as boolean);
      btn.addEventListener("mousedown", (e) => e.preventDefault());
      btn.addEventListener("click", () => {
        const open = !(dom.dataset.open === "true");
        const pos = getPos();
        if (!editor.isEditable || typeof pos !== "number") { sync(open); return; } // read-only: view state only
        editor.chain().command(({ tr }) => { tr.setNodeMarkup(pos, undefined, { ...node.attrs, open }); return true; }).run();
      });
      return {
        dom,
        contentDOM: body,
        update: (updated) => {
          if (updated.type !== node.type) return false;
          node = updated;
          sync(updated.attrs.open as boolean);
          return true;
        },
        ignoreMutation: (m) => m.type !== "selection" && ((m.type === "attributes" && m.target === dom) || btn.contains(m.target)),
        stopEvent: (e) => btn.contains(e.target as globalThis.Node),
      };
    };
  },
  addKeyboardShortcuts() {
    return {
      Enter: ({ editor }) => {
        const { $from, empty } = editor.state.selection;
        if (!empty || $from.parent.type.name !== "detailsSummary") return false;
        const details = $from.node($from.depth - 1);
        const detailsPos = $from.before($from.depth - 1);
        if (details.attrs.open) {
          // jump to the start of the toggle's body
          return editor.commands.setTextSelection($from.after() + 2);
        }
        const after = detailsPos + details.nodeSize;
        return editor.chain().insertContentAt(after, { type: "paragraph" }).setTextSelection(after + 1).run();
      },
      Backspace: ({ editor }) => {
        const { $from, empty } = editor.state.selection;
        if (!empty || $from.parent.type.name !== "detailsSummary" || $from.parentOffset !== 0) return false;
        // unwrap: summary becomes a paragraph, followed by the toggle's body blocks
        const detailsPos = $from.before($from.depth - 1);
        const details = $from.node($from.depth - 1);
        const { schema } = editor.state;
        const blocks = [schema.nodes.paragraph!.create(null, details.child(0).content)];
        details.child(1).forEach((b) => {
          if (b.type.name !== "paragraph" || b.content.size) blocks.push(b);
        });
        return editor.chain()
          .command(({ tr }) => { tr.replaceWith(detailsPos, detailsPos + details.nodeSize, blocks); return true; })
          .setTextSelection(detailsPos + 1)
          .run();
      },
    };
  },
});

// ------------------------------------------------------------------ block helpers (move / duplicate / select)
/** Depth of the "block" the cursor is in: the closest list item, else the top-level block. */
function blockDepth(editor: Editor): number {
  const { $from } = editor.state.selection;
  for (let d = $from.depth; d > 0; d--) {
    const name = $from.node(d).type.name;
    if (name === "listItem" || name === "taskItem") return d;
  }
  return Math.min(1, $from.depth);
}

/** Position + node of the current block, or of the selected block when a whole block is selected. */
export function currentBlock(editor: Editor): { pos: number; depth: number } | null {
  const sel = editor.state.selection as typeof editor.state.selection & { node?: { isBlock: boolean } };
  if (sel.node?.isBlock) {
    const depth = sel.$from.depth + 1;
    return { pos: sel.from, depth };
  }
  const depth = blockDepth(editor);
  if (depth < 1) return null;
  return { pos: editor.state.selection.$from.before(depth), depth };
}

export function moveBlock(editor: Editor, dir: -1 | 1): boolean {
  const block = currentBlock(editor);
  if (!block) return false;
  const { state } = editor;
  const $pos = state.doc.resolve(block.pos);
  const parent = $pos.parent;
  const index = $pos.index();
  const node = parent.child(index);
  const target = index + dir;
  if (target < 0 || target >= parent.childCount) return true; // at the edge: swallow the key
  const sibling = parent.child(target);
  const isNodeSel = !!(state.selection as { node?: unknown }).node;
  const offset = state.selection.from - block.pos;
  const newPos = dir === -1 ? block.pos - sibling.nodeSize : block.pos + sibling.nodeSize;
  const chain = editor.chain().command(({ tr }) => {
    tr.delete(block.pos, block.pos + node.nodeSize);
    tr.insert(newPos, node);
    return true;
  });
  return (isNodeSel ? chain.setNodeSelection(newPos) : chain.setTextSelection(newPos + offset)).scrollIntoView().run();
}

export function duplicateBlock(editor: Editor): boolean {
  const block = currentBlock(editor);
  if (!block) return false;
  const node = editor.state.doc.nodeAt(block.pos);
  if (!node) return false;
  const end = block.pos + node.nodeSize;
  const offset = editor.state.selection.from - block.pos;
  return editor.chain().command(({ tr }) => { tr.insert(end, node); return true; })
    .setTextSelection(end + Math.max(1, offset)).scrollIntoView().run();
}

export function selectBlock(editor: Editor): boolean {
  const block = currentBlock(editor);
  if (!block) return false;
  return editor.commands.setNodeSelection(block.pos);
}

export function deleteBlockAt(editor: Editor, pos: number): boolean {
  const node = editor.state.doc.nodeAt(pos);
  if (!node) return false;
  return editor.chain().focus().command(({ tr }) => { tr.delete(pos, pos + node.nodeSize); return true; }).run();
}

/** Wrap the current paragraph/heading in a toggle, keeping its text as the toggle's title. */
export function setToggle(editor: Editor): boolean {
  const { $from } = editor.state.selection;
  const block = $from.parent;
  if (!block.isTextblock || block.type.name === "detailsSummary" || block.type.name === "codeBlock") return false;
  const pos = $from.before();
  const { schema } = editor.state;
  const details = schema.nodes.details!.create({ open: true }, [
    schema.nodes.detailsSummary!.create(null, block.content),
    schema.nodes.detailsContent!.create(null, schema.nodes.paragraph!.create()),
  ]);
  return editor.chain().focus()
    .command(({ tr }) => { tr.replaceWith(pos, pos + block.nodeSize, details); return true; })
    .setTextSelection(pos + 2 + block.content.size)
    .run();
}

export function toggleTodo(editor: Editor): boolean {
  if (!editor.isActive("taskItem")) return false;
  const checked = !!editor.getAttributes("taskItem").checked;
  return editor.commands.updateAttributes("taskItem", { checked: !checked });
}

// ------------------------------------------------------------------ block types (slash menu + "turn into")
export type BlockKey =
  | "text" | "h1" | "h2" | "h3" | "bullet" | "numbered" | "todo" | "toggle" | "quote" | "callout" | "code" | "divider";

export interface BlockType {
  key: BlockKey;
  label: string;
  description: string;
  keywords: string[];
  shortcut?: string;
  /** false: inserts a block rather than converting the current one (not offered under "Turn into") */
  convertible: boolean;
}

export const BLOCK_TYPES: BlockType[] = [
  { key: "text", label: "Text", description: "Plain paragraph", keywords: ["paragraph", "plain", "p"], shortcut: "Mod+Alt+0", convertible: true },
  { key: "h1", label: "Heading 1", description: "Big section heading", keywords: ["title", "h1", "#"], shortcut: "Mod+Alt+1", convertible: true },
  { key: "h2", label: "Heading 2", description: "Medium section heading", keywords: ["subtitle", "h2", "##"], shortcut: "Mod+Alt+2", convertible: true },
  { key: "h3", label: "Heading 3", description: "Small section heading", keywords: ["h3", "###"], shortcut: "Mod+Alt+3", convertible: true },
  { key: "bullet", label: "Bulleted list", description: "Simple bulleted list", keywords: ["ul", "unordered", "list", "-"], shortcut: "Mod+Shift+8", convertible: true },
  { key: "numbered", label: "Numbered list", description: "List with numbering", keywords: ["ol", "ordered", "list", "1."], shortcut: "Mod+Shift+7", convertible: true },
  { key: "todo", label: "To-do list", description: "Track tasks with checkboxes", keywords: ["todo", "task", "checkbox", "check", "[]"], shortcut: "Mod+Shift+9", convertible: true },
  { key: "toggle", label: "Toggle", description: "Collapsible section", keywords: ["details", "collapse", "expand", "fold"], convertible: true },
  { key: "quote", label: "Quote", description: "Capture a quotation", keywords: ["blockquote", "citation", ">"], convertible: true },
  { key: "callout", label: "Callout", description: "Make writing stand out", keywords: ["note", "info", "tip", "box"], convertible: true },
  { key: "code", label: "Code block", description: "Monospaced code snippet", keywords: ["snippet", "pre", "```"], convertible: true },
  { key: "divider", label: "Divider", description: "Visually separate blocks", keywords: ["hr", "line", "separator", "---"], convertible: false },
];

/** Convert the block(s) in the selection to `key` (or insert a divider). */
export function applyBlock(editor: Editor, key: BlockKey): boolean {
  if (key === "divider") return editor.chain().focus().setHorizontalRule().run();
  if (editor.isActive("detailsSummary")) return false;
  const c = () => editor.chain().focus().clearNodes();
  switch (key) {
    case "text": return c().run();
    case "h1": case "h2": case "h3":
      return c().setHeading({ level: Number(key[1]) as 1 | 2 | 3 }).run();
    case "bullet": return c().toggleBulletList().run();
    case "numbered": return c().toggleOrderedList().run();
    case "todo": return c().toggleTaskList().run();
    case "quote": return c().wrapIn("blockquote").run();
    case "callout": return c().wrapIn("callout").run();
    case "code": return c().setCodeBlock().run();
    case "toggle": c().run(); return setToggle(editor);
  }
}

export function activeBlock(editor: Editor): BlockKey {
  if (editor.isActive("heading", { level: 1 })) return "h1";
  if (editor.isActive("heading", { level: 2 })) return "h2";
  if (editor.isActive("heading", { level: 3 })) return "h3";
  if (editor.isActive("taskList")) return "todo";
  if (editor.isActive("orderedList")) return "numbered";
  if (editor.isActive("bulletList")) return "bullet";
  if (editor.isActive("codeBlock")) return "code";
  if (editor.isActive("details")) return "toggle";
  if (editor.isActive("callout")) return "callout";
  if (editor.isActive("blockquote")) return "quote";
  return "text";
}

export function filterBlocks(query: string): BlockType[] {
  const q = query.trim().toLowerCase();
  if (!q) return BLOCK_TYPES;
  const scored = BLOCK_TYPES.map((b) => {
    const label = b.label.toLowerCase();
    const score = label.startsWith(q) ? 3 : label.split(/\s+/).some((w) => w.startsWith(q)) ? 2
      : b.keywords.some((k) => k.startsWith(q)) ? 1 : 0;
    return { b, score };
  }).filter((x) => x.score > 0);
  return scored.sort((a, b) => b.score - a.score).map((x) => x.b);
}

// ------------------------------------------------------------------ keyboard shortcuts
// (Ctrl/Cmd+K and Ctrl/Cmd+/ are handled in the editor's handleKeyDown so they can stop the global palette.)
export const BlockKeymap = Extension.create({
  name: "noteBlockKeymap",
  priority: 1000,
  addKeyboardShortcuts() {
    const e = () => this.editor;
    return {
      "Mod-Alt-0": () => e().chain().focus().clearNodes().run(),
      "Mod-Enter": () => toggleTodo(e()),
      "Mod-Shift-ArrowUp": () => moveBlock(e(), -1),
      "Mod-Shift-ArrowDown": () => moveBlock(e(), 1),
      "Mod-d": () => duplicateBlock(e()),
      Escape: () => selectBlock(e()),
    };
  },
});

// ------------------------------------------------------------------ the whole schema
export const editorExtensions = [
  StarterKit.configure({
    link: {
      openOnClick: false,
      autolink: true,
      defaultProtocol: "https",
      protocols: ["mailto"],
      isAllowedUri: (url, ctx) => SAFE_URL.test(url) && ctx.defaultValidate(url),
      HTMLAttributes: { rel: "noopener noreferrer nofollow", target: "_blank" },
    },
    dropcursor: { width: 3, color: false, class: "note-dropcursor" },
  }),
  TaskList,
  TaskItem.configure({ nested: true, a11y: { checkboxLabel: (node, checked) => `${checked ? "Done" : "To do"}: ${node.textContent || "empty to-do"}` } }),
  Highlight,
  Callout,
  Details,
  DetailsSummary,
  DetailsContent,
  Placeholder.configure({
    includeChildren: true,
    placeholder: ({ node, pos, editor }) => {
      if (node.type.name === "heading") return `Heading ${node.attrs.level as number}`;
      if (node.type.name === "detailsSummary") return "Toggle";
      if (node.type.name !== "paragraph") return "";
      const parent = editor.state.doc.resolve(pos).parent.type.name;
      if (parent === "listItem" || parent === "taskItem") return "List";
      return "Type '/' for commands";
    },
  }),
  BlockKeymap,
];

