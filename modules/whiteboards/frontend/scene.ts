/* The stored board snapshot. Pure helpers, no Excalidraw import, so the list page stays light. */

export const SNAPSHOT_FORMAT = "excalidraw";
/** Mirrors the backend cap (domain.MAX_SNAPSHOT_BYTES). */
export const MAX_SNAPSHOT_BYTES = 5 * 1024 * 1024;

/** Only these appState fields are stored; everything else (zoom, scroll, selection, tool) is per viewer. */
export interface StoredAppState {
  viewBackgroundColor?: string;
  gridSize?: number | null;
  gridStep?: number;
}

export interface ExcalidrawSnapshot {
  format: typeof SNAPSHOT_FORMAT;
  version: 1;
  elements: unknown[];
  appState: StoredAppState;
  /** Image data (BinaryFileData by file id) for images still on the board. */
  files: Record<string, unknown>;
}

export type SnapshotKind = "empty" | "excalidraw" | "legacy";

export function snapshotKind(snapshot: Record<string, unknown> | null | undefined): SnapshotKind {
  if (!snapshot || Object.keys(snapshot).length === 0) return "empty";
  if (snapshot.format === SNAPSHOT_FORMAT && Array.isArray(snapshot.elements)) return "excalidraw";
  return "legacy";   // e.g. boards drawn with the previous (tldraw) editor
}

export function asExcalidraw(snapshot: Record<string, unknown>): ExcalidrawSnapshot | null {
  return snapshotKind(snapshot) === "excalidraw" ? (snapshot as unknown as ExcalidrawSnapshot) : null;
}

/** UTF-8 size of the snapshot as JSON, the way the backend measures it. */
export function snapshotBytes(json: string): number {
  return new TextEncoder().encode(json).length;
}

export function formatMb(bytes: number): string {
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
