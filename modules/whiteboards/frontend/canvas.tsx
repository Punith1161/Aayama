"use client";
/* Loaded only in the browser via next/dynamic({ ssr: false }) — tldraw needs the DOM. */
import * as React from "react";
import { Tldraw, getSnapshot, type Editor, type TLEditorSnapshot } from "tldraw";
import "tldraw/tldraw.css";
import { ApiError } from "@aayama/sdk";
import { boardsApi, type Board } from "./api";

export type SaveStatus = "saved" | "unsaved" | "saving" | "error" | "conflict";

const DEBOUNCE_MS = 1500;
const MAX_THUMB = 400 * 1024;

export default function BoardCanvas({ workspaceId, board, etag, readOnly, onStatus }: {
  workspaceId: string;
  board: Board;
  etag: string;
  readOnly: boolean;
  onStatus: (s: SaveStatus) => void;
}) {
  const editorRef = React.useRef<Editor | null>(null);
  const etagRef = React.useRef(etag);
  const timer = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  const saving = React.useRef(false);
  const dirty = React.useRef(false);
  const stopped = React.useRef(false);

  const save = React.useCallback(async () => {
    const editor = editorRef.current;
    if (!editor || stopped.current || !dirty.current) return;
    if (saving.current) { timer.current = setTimeout(() => void save(), DEBOUNCE_MS); return; }
    saving.current = true;
    dirty.current = false;
    onStatus("saving");
    try {
      const { document } = getSnapshot(editor.store);
      let thumb: string | undefined;
      const ids = [...editor.getCurrentPageShapeIds()];
      if (ids.length) {
        const out = await editor.getSvgString(ids, { background: true, padding: 16 }).catch(() => undefined);
        if (out && out.svg.length < MAX_THUMB) thumb = out.svg;
      }
      const res = await boardsApi.saveSnapshot(workspaceId, board.id, etagRef.current, { document }, thumb);
      etagRef.current = res.etag;
      onStatus(dirty.current ? "unsaved" : "saved");
    } catch (e) {
      if (e instanceof ApiError && e.status === 412) {
        stopped.current = true;
        onStatus("conflict");
      } else {
        dirty.current = true;
        onStatus("error");
      }
    } finally {
      saving.current = false;
    }
  }, [board.id, onStatus, workspaceId]);

  const onMount = React.useCallback((editor: Editor) => {
    editorRef.current = editor;
    if (readOnly) editor.updateInstanceState({ isReadonly: true });
    return editor.store.listen(() => {
      if (stopped.current) return;
      dirty.current = true;
      onStatus("unsaved");
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(() => void save(), DEBOUNCE_MS);
    }, { source: "user", scope: "document" });
  }, [onStatus, readOnly, save]);

  React.useEffect(() => {
    editorRef.current?.updateInstanceState({ isReadonly: readOnly });   // permissions may load after mount
  }, [readOnly]);

  React.useEffect(() => () => {
    if (timer.current) clearTimeout(timer.current);
    if (dirty.current && !stopped.current) void save();   // flush pending edits on unmount
  }, [save]);

  const initial = board.snapshot && Object.keys(board.snapshot).length > 0
    ? (board.snapshot as unknown as Partial<TLEditorSnapshot>) : undefined;

  return (
    <Tldraw
      snapshot={initial as TLEditorSnapshot | undefined}
      onMount={onMount}
      licenseKey={process.env.NEXT_PUBLIC_TLDRAW_LICENSE_KEY || undefined}
    />
  );
}
