/** Page-like editor typography. Scoped to `.note-prose`; design tokens only. */
export const proseClass = "note-prose";

export const proseCss = `
.note-prose { min-height: 40vh; font-size: 16px; line-height: 1.65; color: var(--fg); outline: none; padding-bottom: 30vh; caret-color: var(--accent); }
.note-prose { overflow-wrap: anywhere; }
.note-prose img, .note-prose video { max-width: 100%; height: auto; }
.note-prose p { margin: 2px 0; padding: 3px 2px; }
.note-prose h1, .note-prose h2, .note-prose h3 { font-weight: 650; letter-spacing: -0.01em; line-height: 1.3; padding: 3px 2px; }
.note-prose h1 { font-size: 1.875em; margin: 1.1em 0 4px; }
.note-prose h2 { font-size: 1.5em; margin: 0.9em 0 2px; }
.note-prose h3 { font-size: 1.25em; margin: 0.7em 0 2px; }
.note-prose > :first-child { margin-top: 0; }
.note-prose ul, .note-prose ol { padding-left: 1.6em; margin: 2px 0; }
.note-prose ul { list-style: disc; }
.note-prose ul ul { list-style: circle; }
.note-prose ul ul ul { list-style: square; }
.note-prose ol { list-style: decimal; }
.note-prose li > p { padding: 1px 2px; margin: 0; }
.note-prose li::marker { color: var(--fg-2); }
.note-prose blockquote { border-left: 3px solid var(--fg); padding: 2px 0 2px 14px; margin: 6px 0; font-size: 1.05em; }
.note-prose pre { margin: 6px 0; overflow-x: auto; border-radius: 6px; background: var(--surface-2); padding: 14px 16px; font-family: var(--font-mono, ui-monospace, monospace); font-size: 0.875em; line-height: 1.55; tab-size: 2; }
.note-prose pre code { background: none; padding: 0; color: inherit; font-size: inherit; }
.note-prose code { border-radius: 4px; background: var(--surface-2); color: var(--danger); padding: 0.15em 0.35em; font-family: var(--font-mono, ui-monospace, monospace); font-size: 0.85em; }
.note-prose a { color: var(--accent); text-decoration: underline; text-decoration-color: var(--border-strong); text-underline-offset: 2px; cursor: pointer; }
.note-prose a:hover { text-decoration-color: var(--accent); }
.note-prose mark { background: var(--highlight-soft); color: inherit; border-radius: 3px; padding: 0 2px; box-decoration-break: clone; -webkit-box-decoration-break: clone; }
.note-prose hr { border: none; border-top: 1px solid var(--border); margin: 14px 0; padding: 0; cursor: pointer; }
.note-prose hr.ProseMirror-selectednode { border-top-color: var(--accent); }
.note-prose .ProseMirror-selectednode:not(hr) { outline: none; background: var(--accent-soft); border-radius: 4px; box-shadow: 0 0 0 3px var(--accent-soft); }
.note-prose ::selection { background: var(--ring-soft); }

/* placeholders */
.note-prose .is-empty::before, .note-prose .is-editor-empty::before {
  content: attr(data-placeholder); float: left; height: 0; pointer-events: none; color: var(--muted); opacity: 0.8;
}

/* to-do list */
.note-prose ul[data-type="taskList"], .note-prose ul:has(> li > label > input[type="checkbox"]) { list-style: none; padding-left: 0; margin: 2px 0; }
.note-prose ul[data-type="taskList"] ul[data-type="taskList"], .note-prose li:has(> label > input[type="checkbox"]) ul { padding-left: 1.6em; }
.note-prose li[data-type="taskItem"], .note-prose li:has(> label > input[type="checkbox"]) { display: flex; align-items: flex-start; gap: 8px; margin: 0; padding: 0; }
.note-prose li[data-type="taskItem"]::marker, .note-prose li:has(> label > input[type="checkbox"])::marker { content: ""; }
.note-prose li[data-type="taskItem"] > label, .note-prose li:has(> label > input[type="checkbox"]) > label { flex: none; display: flex; align-items: center; height: 1.65em; margin-top: 2px; user-select: none; }
.note-prose li[data-type="taskItem"] > label input, .note-prose li > label > input[type="checkbox"] { width: 16px; height: 16px; margin: 0; cursor: pointer; accent-color: var(--accent); }
.note-prose li[data-type="taskItem"] > div, .note-prose li:has(> label > input[type="checkbox"]) > div { flex: 1; min-width: 0; }
.note-prose li:has(> label > input[type="checkbox"]) > div > p { margin: 0; padding: 3px 2px; }
.note-prose li[data-type="taskItem"][data-checked="true"] > div > p, .note-prose li[data-checked="true"] > div > p { color: var(--muted); text-decoration: line-through; text-decoration-color: var(--border-strong); }

/* toggle */
.note-prose [data-type="details"] { display: flex; align-items: flex-start; gap: 2px; margin: 2px 0; }
.note-prose .note-toggle-btn { flex: none; display: grid; place-items: center; width: 22px; height: 22px; margin-top: 4px; border-radius: 4px; color: var(--fg-2); cursor: pointer; background: none; border: 0; }
.note-prose .note-toggle-btn:hover { background: var(--surface-2); }
.note-prose .note-toggle-btn:focus-visible { outline: 2px solid var(--ring); outline-offset: 1px; }
.note-prose .note-toggle-btn svg { transform: rotate(0deg); }
.note-prose [data-type="details"][data-open="true"] > .note-toggle-btn svg { transform: rotate(90deg); }
.note-prose .note-toggle-body { flex: 1; min-width: 0; }
.note-prose [data-type="details-summary"] { padding: 3px 2px; font-weight: 500; }
.note-prose [data-type="details"][data-open="false"] [data-type="details-content"] { display: none; }
.note-prose [data-type="details-content"] { padding-left: 2px; }

/* callout */
.note-prose [data-type="callout"] { position: relative; margin: 6px 0; padding: 12px 16px 12px 44px; border-radius: 6px; background: var(--accent-soft); border: 1px solid var(--border); }
.note-prose [data-type="callout"]::before {
  content: ""; position: absolute; left: 16px; top: 17px; width: 16px; height: 16px; background: var(--accent);
  -webkit-mask: var(--note-callout-icon) center / contain no-repeat; mask: var(--note-callout-icon) center / contain no-repeat;
}
.note-prose [data-type="callout"] > p:first-child { margin-top: 0; }
.note-prose [data-type="callout"] > :last-child { margin-bottom: 0; }

/* drag and drop */
.note-dropcursor { background: var(--accent); border-radius: 2px; opacity: 0.8; }
.note-prose.ProseMirror-hideselection *::selection { background: transparent; }

@media (prefers-reduced-motion: no-preference) {
  .note-prose .note-toggle-btn svg { transition: transform 120ms ease; }
  .note-prose .ProseMirror-selectednode { transition: background-color 120ms ease; }
}
.note-prose { --note-callout-icon: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='black' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M15 14c.2-1 .7-1.7 1.5-2.5 1-.9 1.5-2.2 1.5-3.5A6 6 0 0 0 6 8c0 1 .2 2.2 1.5 3.5.7.7 1.3 1.5 1.5 2.5'/%3E%3Cpath d='M9 18h6'/%3E%3Cpath d='M10 22h4'/%3E%3C/svg%3E"); }
`;
