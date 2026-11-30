"""Pure document rules. No framework imports."""

from __future__ import annotations

import uuid

BUCKET = "documents"
PREVIEWABLE_PREFIXES = ("image/",)
PREVIEWABLE_TYPES = ("application/pdf",)


def clean_name(name: str) -> str:
    """Strip whitespace and path separators so a name can never address another folder."""
    cleaned = name.replace("/", "-").replace("\\", "-").strip()
    return cleaned


def would_create_cycle(folder_id: uuid.UUID, new_parent_id: uuid.UUID | None,
                       ancestors_of_new_parent: list[uuid.UUID]) -> bool:
    """Moving `folder_id` under `new_parent_id` is a cycle when the new parent is the folder itself
    or one of its descendants, i.e. the folder appears in the new parent's ancestor chain."""
    if new_parent_id is None:
        return False
    return new_parent_id == folder_id or folder_id in ancestors_of_new_parent


def previewable(mime_type: str) -> bool:
    return mime_type.startswith(PREVIEWABLE_PREFIXES) or mime_type in PREVIEWABLE_TYPES


def doc_path(document_id: uuid.UUID | str) -> str:
    return f"documents?doc={document_id}"
