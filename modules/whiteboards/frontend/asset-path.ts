/*
 * Must be imported before "@excalidraw/excalidraw": Excalidraw registers its fonts while its module evaluates
 * and reads window.EXCALIDRAW_ASSET_PATH at that moment. Fonts are self-hosted (copied to
 * apps/web/public/excalidraw by modules/whiteboards/scripts/copy-excalidraw-assets.mjs).
 *
 * Excalidraw always appends an esm.sh CDN copy as a second font source. The CSP (font-src 'self') blocks it,
 * but Chrome still logs a violation per font face (~230 on every board open), so drop that fallback from the
 * FontFace sources. The CJK font (Xiaolai) isn't self-hosted; those characters fall back to system fonts.
 */
declare global {
  interface Window { EXCALIDRAW_ASSET_PATH?: string | string[]; __aayamaFontFacePatched?: boolean }
}

const CDN_SOURCE = /,\s*url\(https:\/\/esm\.sh\/@excalidraw\/[^)]*\)(\s*format\([^)]*\))?/g;

if (typeof window !== "undefined") {
  window.EXCALIDRAW_ASSET_PATH = "/excalidraw/";
  if (!window.__aayamaFontFacePatched && typeof window.FontFace === "function") {
    window.__aayamaFontFacePatched = true;
    const Native = window.FontFace;
    const Patched = function FontFace(family: string, source: string | BufferSource, descriptors?: FontFaceDescriptors) {
      const src = typeof source === "string" && source.includes("esm.sh/@excalidraw/") ? source.replace(CDN_SOURCE, "") : source;
      return new Native(family, src, descriptors);
    } as unknown as typeof FontFace;
    Patched.prototype = Native.prototype;
    window.FontFace = Patched;
  }
}

export {};
