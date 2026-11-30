"""Turning provider messages into mailbox rows. Pure stdlib, no I/O.

Everything that comes from a mail server is untrusted: HTML is reduced to plain text (scripts, styles and
markup dropped, entities decoded), header values are length-capped and stripped of control characters."""

from __future__ import annotations

import base64
import email
import email.policy
import email.utils
import re
from dataclasses import dataclass, field
from datetime import UTC, datetime
from email.message import EmailMessage
from html import unescape
from html.parser import HTMLParser
from typing import Any

MAX_BODY = 100_000
MAX_SUBJECT = 500
MAX_ADDRESS = 320
MAX_RECIPIENTS = 100
MAX_MESSAGE_ID = 1000

_CTRL = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]")
_BLOCK_TAGS = {"p", "div", "br", "tr", "li", "h1", "h2", "h3", "h4", "h5", "h6", "blockquote", "pre", "table",
               "hr", "section", "article", "header", "footer", "ul", "ol"}
_SKIP_TAGS = {"script", "style", "head", "title", "noscript", "template", "svg"}


@dataclass
class ParsedMail:
    message_id: str
    from_address: str
    to_addresses: list[str]
    subject: str
    body_text: str
    received_at: datetime
    external_id: str
    source_folder: str
    extra: dict[str, Any] = field(default_factory=dict)

    def as_values(self) -> dict[str, Any]:
        return {"message_id": self.message_id, "from_address": self.from_address, "to_addresses": self.to_addresses,
                "subject": self.subject, "body_text": self.body_text, "received_at": self.received_at,
                "external_id": self.external_id, "source_folder": self.source_folder}


class _TextExtractor(HTMLParser):
    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self.parts: list[str] = []
        self._skip = 0

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        if tag in _SKIP_TAGS:
            self._skip += 1
        elif tag in _BLOCK_TAGS:
            self.parts.append("\n")

    def handle_endtag(self, tag: str) -> None:
        if tag in _SKIP_TAGS:
            self._skip = max(0, self._skip - 1)
        elif tag in _BLOCK_TAGS:
            self.parts.append("\n")

    def handle_data(self, data: str) -> None:
        if not self._skip:
            self.parts.append(data)


def html_to_text(html: str) -> str:
    """Visible text of an HTML body; never returns markup."""
    p = _TextExtractor()
    try:
        p.feed(html)
        p.close()
        text = "".join(p.parts)
    except Exception:  # malformed markup: fall back to stripping tags
        text = unescape(re.sub(r"<[^>]*>", " ", html))
    text = re.sub(r"[ \t\r\f\v ]+", " ", text)
    text = re.sub(r" *\n *", "\n", text)
    return re.sub(r"\n{3,}", "\n\n", text).strip()


def clean(value: Any, limit: int) -> str:
    return _CTRL.sub("", str(value or "")).replace("\r", "").replace("\n", " ").strip()[:limit]


def clean_body(value: str) -> str:
    text = _CTRL.sub("", value.replace("\r\n", "\n").replace("\r", "\n"))
    return re.sub(r"\n{4,}", "\n\n\n", text).strip()[:MAX_BODY]


def format_address(name: str, addr: str) -> str:
    addr = clean(addr, MAX_ADDRESS)
    name = clean(name, 200).replace('"', "").replace("<", "").replace(">", "")
    out = f"{name} <{addr}>" if name and addr else (addr or name)
    return out[:MAX_ADDRESS]


def parse_from(raw: str) -> str:
    name, addr = email.utils.parseaddr(clean(raw, 2000))
    return format_address(name, addr) or clean(raw, MAX_ADDRESS) or "(unknown sender)"


def parse_recipients(*raws: str) -> list[str]:
    out: list[str] = []
    for name, addr in email.utils.getaddresses([clean(r, 20_000) for r in raws if r]):
        if addr and "@" in addr:
            out.append(format_address(name, addr))
        if len(out) >= MAX_RECIPIENTS:
            break
    return out


def parse_date(raw: str | None, fallback: datetime) -> datetime:
    if raw:
        try:
            d = email.utils.parsedate_to_datetime(raw)
            return d if d.tzinfo else d.replace(tzinfo=UTC)
        except (TypeError, ValueError, IndexError):
            pass
    return fallback


def normalise_message_id(raw: str | None, fallback: str) -> str:
    mid = clean(raw, MAX_MESSAGE_ID)
    return (mid or fallback)[:MAX_MESSAGE_ID]


# --------------------------------------------------------------------------- RFC 822 (IMAP)
def _body_of(msg: EmailMessage) -> str:
    part = None
    try:
        part = msg.get_body(preferencelist=("plain", "html"))
    except Exception:  # noqa: S110 - malformed structure: fall back below
        part = None
    if part is None:
        return ""
    try:
        content = part.get_content()
    except Exception:
        payload = part.get_payload(decode=True)
        content = payload.decode("utf-8", "replace") if isinstance(payload, bytes) else str(payload or "")
    if not isinstance(content, str):
        return ""
    return html_to_text(content) if part.get_content_type() == "text/html" else content


def parse_rfc822(raw: bytes, *, folder: str, external_id: str, fallback_date: datetime) -> ParsedMail:
    msg = email.message_from_bytes(raw, policy=email.policy.default)
    assert isinstance(msg, EmailMessage)

    def h(name: str) -> str:
        try:
            v = msg.get(name)
        except Exception:
            return ""
        return str(v) if v is not None else ""

    return ParsedMail(
        message_id=normalise_message_id(h("Message-ID"), f"<{external_id}@aayama.sync>"),
        from_address=parse_from(h("From")),
        to_addresses=parse_recipients(h("To"), h("Cc")),
        subject=clean(h("Subject"), MAX_SUBJECT),
        body_text=clean_body(_body_of(msg)),
        received_at=parse_date(h("Date"), fallback_date),
        external_id=external_id[:500],
        source_folder=folder[:300],
    )


# --------------------------------------------------------------------------- Gmail (format=full)
def _b64url(data: str) -> bytes:
    return base64.urlsafe_b64decode(data + "=" * (-len(data) % 4))


def _gmail_parts(payload: dict[str, Any]) -> tuple[str | None, str | None]:
    plain: str | None = None
    html: str | None = None
    stack = [payload]
    while stack:
        part = stack.pop(0)
        mime = str(part.get("mimeType") or "")
        data = (part.get("body") or {}).get("data")
        if data and not (part.get("filename") or ""):
            try:
                text = _b64url(str(data)).decode("utf-8", "replace")
            except (ValueError, TypeError):
                text = ""
            if mime == "text/plain" and plain is None:
                plain = text
            elif mime == "text/html" and html is None:
                html = text
        stack.extend(part.get("parts") or [])
    return plain, html


def parse_gmail(msg: dict[str, Any], *, folder: str) -> ParsedMail:
    payload = msg.get("payload") or {}
    headers = {str(x.get("name", "")).lower(): str(x.get("value", "")) for x in payload.get("headers") or []}
    try:
        internal = datetime.fromtimestamp(int(msg.get("internalDate") or 0) / 1000, tz=UTC)
    except (TypeError, ValueError):
        internal = datetime.now(UTC)
    plain, html = _gmail_parts(payload)
    body = plain if plain is not None else (html_to_text(html) if html else str(msg.get("snippet") or ""))
    gid = str(msg.get("id") or "")
    return ParsedMail(
        message_id=normalise_message_id(headers.get("message-id"), f"<gmail-{gid}@aayama.sync>"),
        from_address=parse_from(headers.get("from", "")),
        to_addresses=parse_recipients(headers.get("to", ""), headers.get("cc", "")),
        subject=clean(headers.get("subject"), MAX_SUBJECT),
        body_text=clean_body(body),
        received_at=internal if msg.get("internalDate") else parse_date(headers.get("date"), internal),
        external_id=f"gmail:{gid}"[:500],
        source_folder=folder[:300],
        extra={"internal_date": int(msg.get("internalDate") or 0)},
    )


# --------------------------------------------------------------------------- IMAP LIST
def imap_utf7_decode(name: str) -> str:
    """IMAP mailbox name (modified UTF-7, RFC 3501 §5.1.3) → text: `Se&APE-or` → `Señor`, `&-` → `&`.
    A malformed name is returned unchanged."""
    out: list[str] = []
    i = 0
    while i < len(name):
        ch = name[i]
        if ch != "&":
            out.append(ch)
            i += 1
            continue
        end = name.find("-", i + 1)
        if end < 0:
            return name
        chunk = name[i + 1:end]
        if not chunk:
            out.append("&")
        else:
            try:
                raw = base64.b64decode(chunk.replace(",", "/") + "=" * (-len(chunk) % 4), validate=True)
                out.append(raw.decode("utf-16-be"))
            except (ValueError, UnicodeDecodeError):
                return name
        i = end + 1
    return "".join(out)


def imap_utf7_encode(name: str) -> str:
    """Text → IMAP mailbox name (modified UTF-7): what SELECT needs for a name shown decoded."""
    out: list[str] = []
    run: list[str] = []

    def flush() -> None:
        if run:
            b64 = base64.b64encode("".join(run).encode("utf-16-be")).decode("ascii").rstrip("=")
            out.append("&" + b64.replace("/", ",") + "-")
            run.clear()

    for ch in name:
        if 0x20 <= ord(ch) <= 0x7E:
            flush()
            out.append("&-" if ch == "&" else ch)
        else:
            run.append(ch)
    flush()
    return "".join(out)


_LIST = re.compile(rb'^\((?P<flags>[^)]*)\)\s+(?P<delim>"(?:[^"\\]|\\.)*"|NIL)\s+(?P<name>.+)$')


def parse_imap_list(lines: list[Any]) -> list[str]:
    """Selectable folder names from an IMAP LIST response, decoded from modified UTF-7 for display and rule
    matching (quoted form removed). `imap_utf7_encode` gives back the name to SELECT."""
    out: list[str] = []
    for line in lines:
        if not isinstance(line, bytes):
            continue
        m = _LIST.match(line.strip())
        if not m or b"\\noselect" in m.group("flags").lower():
            continue
        name = m.group("name").strip()
        if name.startswith(b'"') and name.endswith(b'"') and len(name) >= 2:
            name = name[1:-1].replace(b'\\"', b'"').replace(b"\\\\", b"\\")
        decoded = imap_utf7_decode(name.decode("utf-8", "replace"))
        if decoded and decoded not in out:
            out.append(decoded)
    return out
