import type { NextConfig } from "next";
import path from "node:path";

const api = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:8000";
const supabase = process.env.NEXT_PUBLIC_SUPABASE_URL ?? "http://localhost:54321";
const isDev = process.env.NODE_ENV !== "production";

const csp = [
  "default-src 'self'",
  // 'wasm-unsafe-eval': the whiteboard (Excalidraw) compiles a WebAssembly font subsetter for SVG/PNG export.
  `script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval'${isDev ? " 'unsafe-eval'" : ""}`,
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob: https:",
  "font-src 'self' data:",
  `connect-src 'self' ${api} ${supabase} ${supabase.replace(/^http/, "ws")} https://*.supabase.co wss://*.supabase.co https://*.ingest.sentry.io https://libraries.excalidraw.com`,   // whiteboard: user-installed shape libraries
  "frame-ancestors 'none'",
  "base-uri 'self'",
  "form-action 'self'",
].join("; ");

const config: NextConfig = {
  reactStrictMode: true,
  // `next dev` writes to its own folder so a production/Cloudflare build can run next to a dev server.
  distDir: process.env.NODE_ENV === "development" ? ".next-dev" : ".next",
  // No next/image in the app; Cloudflare Workers can't run sharp, so skip the optimizer entirely.
  images: { unoptimized: true },
  // Feature modules live in ../../modules/<key>/frontend and are compiled as app code.
  experimental: { externalDir: true },
  outputFileTracingRoot: path.join(__dirname, "../.."),
  output: "standalone",
  transpilePackages: ["@aayama/ui"],
  // Lint runs as its own CI step from the repo root (boundary rules need the monorepo view).
  eslint: { ignoreDuringBuilds: true },
  async headers() {
    return [{
      source: "/:path*",
      headers: [
        { key: "Content-Security-Policy", value: csp },
        { key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains; preload" },
        { key: "X-Content-Type-Options", value: "nosniff" },
        { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
        { key: "X-Frame-Options", value: "DENY" },
        { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
      ],
    }];
  },
};

export default config;
