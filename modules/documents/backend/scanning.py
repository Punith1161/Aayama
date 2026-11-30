"""Virus-scanning hook (Strategy, §14). The provider is chosen later; until then every upload is
recorded with scan_status 'skipped'. A real scanner returns 'clean' or 'infected' (or 'pending' if it
reports asynchronously); 'infected' uploads are marked failed and never get a download URL."""

from __future__ import annotations

from typing import Literal, Protocol

ScanResult = Literal["pending", "clean", "infected", "skipped"]


class VirusScanner(Protocol):
    async def scan(self, bucket: str, path: str, mime_type: str) -> ScanResult: ...


class NoScanner:
    async def scan(self, bucket: str, path: str, mime_type: str) -> ScanResult:
        return "skipped"


_scanner: VirusScanner = NoScanner()


def get_scanner() -> VirusScanner:
    return _scanner


def set_scanner(scanner: VirusScanner | None) -> None:
    global _scanner
    _scanner = scanner or NoScanner()
