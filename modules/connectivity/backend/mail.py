"""Hostinger Mail (IMAP/SMTP credentials): host validation and a real IMAP login check.

Hosts are user-supplied, so they are treated as untrusted (SSRF guard): only public DNS names on the
standard TLS mail ports, and the resolved address must not be private, loopback or link-local.
"""

from __future__ import annotations

import asyncio
import contextlib
import imaplib
import ipaddress
import re
import socket
import ssl
from dataclasses import dataclass

DEFAULT_IMAP_HOST = "imap.hostinger.com"
DEFAULT_IMAP_PORT = 993
DEFAULT_SMTP_HOST = "smtp.hostinger.com"
DEFAULT_SMTP_PORT = 465
IMAP_PORTS = {993}          # implicit TLS only
SMTP_PORTS = {465, 587}     # implicit TLS / STARTTLS
TIMEOUT_SECONDS = 15

_LABEL = re.compile(r"^(?!-)[a-z0-9-]{1,63}(?<!-)$")
_BLOCKED_SUFFIXES = (".localhost", ".local", ".internal", ".lan", ".home", ".arpa", ".test", ".invalid", ".example",
                     ".localdomain", ".corp", ".intranet")


class MailCheckFailed(Exception):
    """Message is safe to show to the user (never includes the password)."""


@dataclass(frozen=True)
class MailServers:
    imap_host: str = DEFAULT_IMAP_HOST
    imap_port: int = DEFAULT_IMAP_PORT
    smtp_host: str = DEFAULT_SMTP_HOST
    smtp_port: int = DEFAULT_SMTP_PORT

    def as_settings(self) -> dict[str, object]:
        return {"imap_host": self.imap_host, "imap_port": self.imap_port, "imap_security": "ssl",
                "smtp_host": self.smtp_host, "smtp_port": self.smtp_port,
                "smtp_security": "ssl" if self.smtp_port == 465 else "starttls"}


def valid_hostname(value: str) -> str | None:
    host = value.strip().lower().rstrip(".")
    if not host or len(host) > 253:
        return None
    try:
        ipaddress.ip_address(host)
        return None                      # IP literals are not allowed
    except ValueError:
        pass
    labels = host.split(".")
    if len(labels) < 2 or not all(_LABEL.match(label) for label in labels):
        return None
    if not re.match(r"^[a-z]{2,63}$|^xn--[a-z0-9-]{1,59}$", labels[-1]):
        return None
    if host == "localhost" or host.endswith(_BLOCKED_SUFFIXES):
        return None
    return host


def servers(imap_host: str | None, imap_port: int | None, smtp_host: str | None, smtp_port: int | None) -> MailServers:
    ih = valid_hostname(imap_host) if imap_host else DEFAULT_IMAP_HOST
    sh = valid_hostname(smtp_host) if smtp_host else DEFAULT_SMTP_HOST
    if not ih:
        raise MailCheckFailed("IMAP server must be a public host name, e.g. imap.hostinger.com")
    if not sh:
        raise MailCheckFailed("SMTP server must be a public host name, e.g. smtp.hostinger.com")
    ip = imap_port or DEFAULT_IMAP_PORT
    sp = smtp_port or DEFAULT_SMTP_PORT
    if ip not in IMAP_PORTS:
        raise MailCheckFailed("IMAP port must be 993 (SSL/TLS)")
    if sp not in SMTP_PORTS:
        raise MailCheckFailed("SMTP port must be 465 (SSL/TLS) or 587 (STARTTLS)")
    return MailServers(ih, ip, sh, sp)


def _public_address(host: str, port: int) -> str:
    try:
        infos = socket.getaddrinfo(host, port, type=socket.SOCK_STREAM)
    except OSError as exc:
        raise MailCheckFailed(f"Couldn't find the mail server {host}") from exc
    for info in infos:
        addr = ipaddress.ip_address(info[4][0])
        if addr.is_global:
            return str(addr)
    raise MailCheckFailed(f"{host} does not resolve to a public address")


def _imap_login(host: str, port: int, email: str, password: str) -> None:
    _public_address(host, port)
    context = ssl.create_default_context()
    try:
        client = imaplib.IMAP4_SSL(host, port, ssl_context=context, timeout=TIMEOUT_SECONDS)
    except (OSError, imaplib.IMAP4.error) as exc:
        raise MailCheckFailed(f"Couldn't connect to {host}:{port}") from exc
    try:
        # Re-check the address we actually reached before sending credentials (DNS may have changed).
        if not ipaddress.ip_address(client.sock.getpeername()[0]).is_global:
            raise MailCheckFailed(f"{host} does not resolve to a public address")
        client.login(email, password)
        client.select("INBOX", readonly=True)
    except imaplib.IMAP4.error as exc:
        raise MailCheckFailed("The mail server rejected the email address or password") from exc
    except OSError as exc:
        raise MailCheckFailed(f"The connection to {host} failed") from exc
    finally:
        with contextlib.suppress(Exception):   # the socket may already be gone
            client.logout()


async def verify_imap(email: str, password: str, srv: MailServers) -> None:
    """Real IMAP login (blocking imaplib runs in a worker thread)."""
    await asyncio.to_thread(_imap_login, srv.imap_host, srv.imap_port, email, password)
