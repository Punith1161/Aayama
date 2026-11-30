"""Pure note rules: TipTap JSON allow-list validation, plain text, tags, slugs. No framework imports.

Rich text is stored ONLY as TipTap/ProseMirror JSON. Anything outside the editor allow-list
(node types, mark types, link schemes) is rejected; unknown attributes are dropped, so stored content
never carries raw HTML, scripts, event handlers or style attributes.
"""

from __future__ import annotations

import json
import re
import uuid
from typing import Any

BLOCK_NODES = {"doc", "paragraph", "heading", "bulletList", "orderedList", "listItem", "blockquote", "codeBlock",
               "horizontalRule", "taskList", "taskItem", "details", "detailsSummary", "detailsContent", "callout"}
INLINE_NODES = {"text", "hardBreak"}
ALLOWED_NODES = BLOCK_NODES | INLINE_NODES
ALLOWED_MARKS = {"bold", "italic", "underline", "strike", "code", "highlight", "link"}
# nodes that only make sense directly inside a specific parent (mirrors the editor schema)
REQUIRED_PARENTS: dict[str, frozenset[str]] = {
    "listItem": frozenset({"bulletList", "orderedList"}),
    "taskItem": frozenset({"taskList"}),
    "detailsSummary": frozenset({"details"}),
    "detailsContent": frozenset({"details"}),
}
# containers: their plain text comes from their children, they add no line break of their own
CONTAINER_NODES = {"doc", "bulletList", "orderedList", "listItem", "blockquote", "taskList", "taskItem", "details",
                   "detailsContent", "callout"}
SAFE_SCHEMES = ("http://", "https://", "mailto:")

MAX_DEPTH = 40
MAX_NODES = 50_000
MAX_BYTES = 1_000_000
MAX_TAGS = 20
SLUG_RE = re.compile(r"^[a-z0-9]+(-[a-z0-9]+)*$")
RESERVED_SLUGS = frozenset({"new", "api", "search", "tags", "by-slug"})

EMPTY_DOC: dict[str, Any] = {"type": "doc", "content": []}


class UnsafeContent(ValueError):
    pass


def _str_or_none(v: Any, *, max_len: int = 200) -> str | None:
    if v is None:
        return None
    if not isinstance(v, str) or len(v) > max_len:
        raise UnsafeContent("attribute values must be short strings")
    return v


def _clean_attrs(node_type: str, attrs: Any) -> dict[str, Any] | None:
    if attrs is None:
        return None
    if not isinstance(attrs, dict):
        raise UnsafeContent(f"{node_type}.attrs must be an object")
    out: dict[str, Any] = {}
    if node_type == "heading":
        level = attrs.get("level", 1)
        if not isinstance(level, int) or isinstance(level, bool) or not 1 <= level <= 6:
            raise UnsafeContent("heading level must be 1-6")
        out["level"] = level
    elif node_type == "orderedList":
        start = attrs.get("start", 1)
        if not isinstance(start, int) or isinstance(start, bool) or not 0 <= start <= 1_000_000:
            raise UnsafeContent("orderedList.start must be a non-negative integer")
        out["start"] = start
        list_type = attrs.get("type")
        if list_type is not None:
            if list_type not in ("1", "a", "A", "i", "I"):
                raise UnsafeContent("orderedList.type is invalid")
            out["type"] = list_type
    elif node_type in ("taskItem", "details"):
        key = "checked" if node_type == "taskItem" else "open"
        value = attrs.get(key, node_type == "details")
        if not isinstance(value, bool):
            raise UnsafeContent(f"{node_type}.{key} must be a boolean")
        out[key] = value
    elif node_type == "codeBlock":
        lang = _str_or_none(attrs.get("language"), max_len=40)
        if lang is not None and not re.fullmatch(r"[A-Za-z0-9_+#.-]*", lang):
            raise UnsafeContent("codeBlock.language is invalid")
        out["language"] = lang
    return out or None


def _clean_mark(mark: Any) -> dict[str, Any]:
    if not isinstance(mark, dict) or not isinstance(mark.get("type"), str):
        raise UnsafeContent("marks must be objects with a type")
    t = mark["type"]
    if t not in ALLOWED_MARKS:
        raise UnsafeContent(f"mark type {t!r} is not allowed")
    if t != "link":
        return {"type": t}
    attrs = mark.get("attrs")
    if not isinstance(attrs, dict):
        raise UnsafeContent("link needs attrs.href")
    href = attrs.get("href")
    if not isinstance(href, str) or len(href) > 2048:
        raise UnsafeContent("link href must be a string")
    normalised = "".join(ch for ch in href.strip() if ch >= " " and ch != "\x7f").lower()
    if not normalised.startswith(SAFE_SCHEMES) or any(c.isspace() for c in href.strip()):
        raise UnsafeContent("links must use http, https or mailto")
    clean: dict[str, Any] = {"href": href.strip()}
    title = _str_or_none(attrs.get("title"))
    if title:
        clean["title"] = title
    # target/rel are fixed by the renderer (noopener); never trust client values
    return {"type": t, "attrs": clean}


class _Walker:
    def __init__(self) -> None:
        self.count = 0
        self.parts: list[str] = []

    def node(self, n: Any, depth: int, parent: str | None) -> dict[str, Any]:
        self.count += 1
        if self.count > MAX_NODES or depth > MAX_DEPTH:
            raise UnsafeContent("document is too large or too deeply nested")
        if not isinstance(n, dict) or not isinstance(n.get("type"), str):
            raise UnsafeContent("every node must be an object with a type")
        t = n["type"]
        if t not in ALLOWED_NODES:
            raise UnsafeContent(f"node type {t!r} is not allowed")
        if (t == "doc") != (parent is None):
            raise UnsafeContent("the root node must be a doc, and only the root")
        if t in REQUIRED_PARENTS and parent not in REQUIRED_PARENTS[t]:
            raise UnsafeContent(f"{t} must be inside {' or '.join(sorted(REQUIRED_PARENTS[t]))}")
        out: dict[str, Any] = {"type": t}
        attrs = _clean_attrs(t, n.get("attrs"))
        if attrs:
            out["attrs"] = attrs
        if t == "text":
            text = n.get("text")
            if not isinstance(text, str) or not text:
                raise UnsafeContent("text nodes need non-empty text")
            out["text"] = text
            marks = n.get("marks")
            if marks is not None:
                if not isinstance(marks, list):
                    raise UnsafeContent("marks must be a list")
                if marks:
                    out["marks"] = [_clean_mark(m) for m in marks]
            self.parts.append(text)
            return out
        if "text" in n or n.get("marks"):
            raise UnsafeContent(f"{t} nodes cannot carry text or marks")
        if t == "hardBreak":
            self.parts.append("\n")
            return out
        children = n.get("content")
        if children is not None:
            if not isinstance(children, list):
                raise UnsafeContent("content must be a list")
            if children:
                out["content"] = [self.node(c, depth + 1, t) for c in children]
        if t in BLOCK_NODES and t not in CONTAINER_NODES:
            self.parts.append("\n")
        return out


def sanitize_doc(doc: Any) -> tuple[dict[str, Any], str]:
    """Validate TipTap JSON against the allow-list. Returns (clean_doc, plain_text) or raises UnsafeContent."""
    if doc is None:
        return dict(EMPTY_DOC), ""
    if len(json.dumps(doc, default=str)) > MAX_BYTES:
        raise UnsafeContent("note is too large (1 MB max)")
    w = _Walker()
    clean = w.node(doc, 0, None)
    clean.setdefault("content", [])
    text = "".join(w.parts)
    text = re.sub(r"[ \t]+\n", "\n", text)
    text = re.sub(r"\n{3,}", "\n\n", text).strip()
    return clean, text


def doc_from_text(text: str) -> dict[str, Any]:
    """Plain text (quick capture) → TipTap doc, one paragraph per line."""
    paras = [line for line in text.replace("\r\n", "\n").split("\n")]
    return {"type": "doc", "content": [
        {"type": "paragraph", "content": [{"type": "text", "text": p}]} if p.strip() else {"type": "paragraph"}
        for p in paras
    ]}


def clean_tags(tags: list[str]) -> list[str]:
    out: list[str] = []
    for t in tags:
        t = re.sub(r"\s+", "-", t.strip().lstrip("#").lower())[:40]
        if t and t not in out:
            out.append(t)
    if len(out) > MAX_TAGS:
        raise ValueError(f"at most {MAX_TAGS} tags")
    return out


def valid_slug(slug: str) -> bool:
    return bool(SLUG_RE.fullmatch(slug)) and len(slug) <= 64 and slug not in RESERVED_SLUGS


def excerpt(plain: str, n: int = 160) -> str:
    one = " ".join(plain.split())
    return one if len(one) <= n else one[: n - 1].rstrip() + "…"


def note_path(slug: str) -> str:
    return f"notes/{slug}"


def note_payload(row: dict[str, Any]) -> dict[str, Any]:
    return {
        "note_id": str(row["id"]),
        "title": row["title"] or "Untitled",
        "slug": row["slug"],
        "project_id": str(row["project_id"]) if row.get("project_id") else None,
        "path": note_path(row["slug"]),
    }


def display_title(title: str) -> str:
    return title.strip() or "Untitled"


def as_uuid(v: Any) -> uuid.UUID:
    return v if isinstance(v, uuid.UUID) else uuid.UUID(str(v))
