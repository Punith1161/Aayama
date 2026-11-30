"use client";
/* Loaded only in the browser via next/dynamic({ ssr: false }) — Excalidraw needs the DOM and is ~1 MB. */
import "./asset-path";   // first: sets window.EXCALIDRAW_ASSET_PATH before Excalidraw registers its fonts
import * as React from "react";
import "@excalidraw/excalidraw/index.css";
import { Excalidraw, MainMenu, WelcomeScreen, exportToSvg, hashElementsVersion, useHandleLibrary } from "@excalidraw/excalidraw";
import type { OrderedExcalidrawElement } from "@excalidraw/excalidraw/element/types";
import type {
  AppState, BinaryFiles, ExcalidrawImperativeAPI, LibraryItems,
} from "@excalidraw/excalidraw/types";
import { ApiError } from "@aayama/sdk";
import { boardsApi, type Board } from "./api";
import {
  MAX_SNAPSHOT_BYTES, SNAPSHOT_FORMAT, asExcalidraw, snapshotBytes, type ExcalidrawSnapshot, type StoredAppState,
} from "./scene";

export type SaveStatus = "saved" | "unsaved" | "saving" | "error" | "conflict" | "too_large";

type Elements = readonly OrderedExcalidrawElement[];

const DEBOUNCE_MS = 1000;
const RETRY_MS = 5000;
const THUMB_EVERY_MS = 10_000;
const MAX_THUMB = 400 * 1024;
const LIBRARY_KEY = "aayama.whiteboards.library";

/** Per-browser shape library (Excalidraw's own library panel), like excalidraw.com. */
const libraryAdapter = {
  load: () => {
    try {
      const raw = window.localStorage.getItem(LIBRARY_KEY);
      return raw ? { libraryItems: JSON.parse(raw) as LibraryItems } : null;
    } catch { return null; }
  },
  save: ({ libraryItems }: { libraryItems: LibraryItems }) => {
    try { window.localStorage.setItem(LIBRARY_KEY, JSON.stringify(libraryItems)); } catch { /* storage full / blocked */ }
  },
};

function storedAppState(a: AppState): StoredAppState {
  return { viewBackgroundColor: a.viewBackgroundColor, gridSize: a.gridSize, gridStep: a.gridStep };
}

/** Changes whenever anything that is saved changes (and not on pointer moves, selection, zoom…). */
function signature(elements: Elements, a: StoredAppState) {
  return `${hashElementsVersion(elements)}|${a.viewBackgroundColor}|${a.gridSize}|${a.gridStep}`;
}

function buildSnapshot(elements: Elements, appState: StoredAppState, files: BinaryFiles): ExcalidrawSnapshot {
  const live = elements.filter((e) => !e.isDeleted);
  const used = new Set(live.flatMap((e) => (e.type === "image" && e.fileId ? [e.fileId as string] : [])));
  const kept: Record<string, unknown> = {};
  for (const [id, f] of Object.entries(files)) if (used.has(id)) kept[id] = f;
  return { format: SNAPSHOT_FORMAT, version: 1, elements: live, appState, files: kept };
}

/** SVG preview for the board list: null clears it (empty board), undefined leaves the stored one. */
async function thumbnail(elements: Elements, appState: StoredAppState, files: BinaryFiles): Promise<string | null | undefined> {
  const live = elements.filter((e) => !e.isDeleted);
  if (!live.length) return null;
  const render = async (els: Elements) => {
    const svg = await exportToSvg({
      elements: els,
      appState: { viewBackgroundColor: appState.viewBackgroundColor ?? "#ffffff", exportBackground: true, exportWithDarkMode: false },
      files,
      exportPadding: 16,
      skipInliningFonts: true,
    });
    return svg.outerHTML;
  };
  let out = await render(live);
  if (out.length > MAX_THUMB) out = await render(live.filter((e) => e.type !== "image"));   // images are the heavy part
  return out.length > MAX_THUMB ? undefined : out;
}

export default function BoardCanvas({ workspaceId, board, etag, readOnly, theme, onStatus, onSizeError }: {
  workspaceId: string;
  board: Board;
  etag: string;
  readOnly: boolean;
  theme: "light" | "dark";
  onStatus: (s: SaveStatus) => void;
  onSizeError: (bytes: number | null) => void;
}) {
  const [api, setApi] = React.useState<ExcalidrawImperativeAPI | null>(null);
  const etagRef = React.useRef(etag);
  const timer = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  const saving = React.useRef(false);
  const stopped = React.useRef(false);
  const latest = React.useRef<{ elements: Elements; appState: StoredAppState; files: BinaryFiles } | null>(null);
  const savedSig = React.useRef<string | null>(null);
  const pendingSig = React.useRef<string | null>(null);
  const lastThumbAt = React.useRef(0);
  const readOnlyRef = React.useRef(readOnly);
  readOnlyRef.current = readOnly;

  useHandleLibrary({ excalidrawAPI: api, adapter: libraryAdapter });

  const initialData = React.useMemo(() => {
    const scene = asExcalidraw(board.snapshot);
    if (!scene) return { appState: { viewBackgroundColor: "#ffffff" } };
    return {
      elements: scene.elements as never,
      appState: { ...scene.appState, gridSize: scene.appState.gridSize ?? undefined },
      files: scene.files as BinaryFiles,
      scrollToContent: true,
    };
  }, [board.snapshot]);

  const save = React.useCallback(async (final = false) => {
    if (timer.current) { clearTimeout(timer.current); timer.current = null; }
    const cur = latest.current;
    if (!cur || stopped.current || readOnlyRef.current) return;
    const sig = signature(cur.elements, cur.appState);
    if (sig === savedSig.current) return;
    if (saving.current) { timer.current = setTimeout(() => void save(), DEBOUNCE_MS); return; }

    const snapshot = buildSnapshot(cur.elements, cur.appState, cur.files);
    const bytes = snapshotBytes(JSON.stringify(snapshot));
    if (bytes > MAX_SNAPSHOT_BYTES) {
      onSizeError(bytes);
      onStatus("too_large");
      return;   // retried on the next change
    }
    onSizeError(null);
    saving.current = true;
    onStatus("saving");
    try {
      let thumb: string | null | undefined;
      if (final || Date.now() - lastThumbAt.current > THUMB_EVERY_MS) {
        thumb = await thumbnail(cur.elements, cur.appState, cur.files).catch(() => undefined);
        lastThumbAt.current = Date.now();
      }
      const res = await boardsApi.saveSnapshot(workspaceId, board.id, etagRef.current, snapshot, thumb);
      etagRef.current = res.etag;
      savedSig.current = sig;
      const now = latest.current ? signature(latest.current.elements, latest.current.appState) : sig;
      onStatus(now === sig ? "saved" : "unsaved");
    } catch (e) {
      if (e instanceof ApiError && e.status === 412) {
        stopped.current = true;
        onStatus("conflict");
      } else if (e instanceof ApiError && e.status === 413) {
        onSizeError(bytes);
        onStatus("too_large");
      } else {
        onStatus("error");
        timer.current = setTimeout(() => void save(), RETRY_MS);
      }
    } finally {
      saving.current = false;
    }
  }, [board.id, onSizeError, onStatus, workspaceId]);

  const saveRef = React.useRef(save);
  React.useEffect(() => { saveRef.current = save; });

  const onChange = React.useCallback((elements: Elements, appState: AppState, files: BinaryFiles) => {
    const stored = storedAppState(appState);
    latest.current = { elements, appState: stored, files };
    const sig = signature(elements, stored);
    if (savedSig.current === null) { savedSig.current = sig; return; }   // first render of the loaded scene
    if (readOnlyRef.current || stopped.current || sig === savedSig.current || sig === pendingSig.current) return;
    pendingSig.current = sig;
    onStatus("unsaved");
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => { pendingSig.current = null; void saveRef.current(); }, DEBOUNCE_MS);
  }, [onStatus]);

  // Save when the tab is hidden or the page is left; flush pending edits on unmount (navigating away in-app).
  React.useEffect(() => {
    const flush = () => { pendingSig.current = null; void saveRef.current(true); };
    const onVisibility = () => { if (document.visibilityState === "hidden") flush(); };
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      const cur = latest.current;
      if (!cur || readOnlyRef.current || stopped.current) return;
      if (saving.current || signature(cur.elements, cur.appState) !== savedSig.current) {
        flush();
        e.preventDefault();
      }
    };
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("pagehide", flush);
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("pagehide", flush);
      window.removeEventListener("beforeunload", onBeforeUnload);
      flush();
    };
  }, []);

  return (
    <Excalidraw
      excalidrawAPI={setApi}
      initialData={initialData}
      onChange={onChange}
      theme={theme}
      viewModeEnabled={readOnly}
      name={board.title}
      autoFocus
      UIOptions={{
        canvasActions: {
          saveToActiveFile: false,
          toggleTheme: null,   // follows the app theme
          loadScene: !readOnly,
          clearCanvas: !readOnly,
          export: { saveFileToDisk: true },
        },
      }}
      // Embedding arbitrary web pages would need frame-src in the CSP; keep embeds off.
      validateEmbeddable={false}
    >
      <MainMenu>
        {!readOnly && <MainMenu.DefaultItems.LoadScene />}
        <MainMenu.DefaultItems.Export />
        <MainMenu.DefaultItems.SaveAsImage />
        <MainMenu.DefaultItems.CommandPalette />
        <MainMenu.DefaultItems.SearchMenu />
        <MainMenu.DefaultItems.Help />
        {!readOnly && <MainMenu.DefaultItems.ClearCanvas />}
        <MainMenu.Separator />
        <MainMenu.DefaultItems.ChangeCanvasBackground />
      </MainMenu>
      {!readOnly && (
        <WelcomeScreen>
          <WelcomeScreen.Hints.MenuHint />
          <WelcomeScreen.Hints.ToolbarHint />
          <WelcomeScreen.Hints.HelpHint />
          <WelcomeScreen.Center>
            <WelcomeScreen.Center.Heading>Draw anything. Changes save automatically.</WelcomeScreen.Center.Heading>
            <WelcomeScreen.Center.Menu>
              <WelcomeScreen.Center.MenuItemLoadScene />
              <WelcomeScreen.Center.MenuItemHelp />
            </WelcomeScreen.Center.Menu>
          </WelcomeScreen.Center>
        </WelcomeScreen>
      )}
    </Excalidraw>
  );
}
