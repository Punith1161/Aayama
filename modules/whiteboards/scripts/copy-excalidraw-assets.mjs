#!/usr/bin/env node
// Copies Excalidraw's canvas fonts into apps/web/public/excalidraw/fonts so they are served from our own
// origin (the CSP allows only same-origin fonts, and we don't want a runtime dependency on a CDN).
// The whiteboard sets window.EXCALIDRAW_ASSET_PATH = "/excalidraw/". Runs before `next dev` / `next build`.
// The CJK font (Xiaolai, ~13 MB) is skipped; those characters fall back to system fonts.
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const web = path.join(root, "apps/web");
const target = path.join(web, "public/excalidraw/fonts");
const stamp = path.join(web, "public/excalidraw/.version");

let pkgDir;
try {
  pkgDir = path.dirname(createRequire(path.join(web, "package.json")).resolve("@excalidraw/excalidraw/package.json"));
} catch {
  // package.json isn't exported; fall back to resolving the main entry.
  try {
    const main = createRequire(path.join(web, "package.json")).resolve("@excalidraw/excalidraw");
    pkgDir = main.slice(0, main.lastIndexOf(`${path.sep}dist${path.sep}`));
  } catch {
    console.warn("[excalidraw] package not installed; skipping font copy");
    process.exit(0);
  }
}
const source = path.join(pkgDir, "dist/prod/fonts");
if (!existsSync(source)) {
  console.warn("[excalidraw] fonts not found; skipping");
  process.exit(0);
}
const version = JSON.parse(readFileSync(path.join(pkgDir, "package.json"), "utf8")).version;
if (existsSync(stamp) && readFileSync(stamp, "utf8").trim() === version && existsSync(target)) process.exit(0);

rmSync(target, { recursive: true, force: true });
mkdirSync(target, { recursive: true });
for (const family of readdirSync(source)) {
  if (family === "Xiaolai") continue;
  cpSync(path.join(source, family), path.join(target, family), { recursive: true });
}
writeFileSync(stamp, `${version}\n`);
console.warn(`[excalidraw] fonts ${version} copied to apps/web/public/excalidraw/fonts`);
