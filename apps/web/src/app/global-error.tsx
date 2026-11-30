"use client";
/* Last-resort screen when the ROOT layout itself fails. It replaces <html>/<body>, so nothing from the app
 * (globals.css, providers, the SDK) can be assumed to work: styles and the Kiri illustration are inline,
 * mirroring the tokens in globals.css and the static fallbacks in /public/50x.html. */
import * as React from "react";

const CSS = `:root{--bg:#f6f8f9;--surface:#fff;--surface-3:#e2e8ec;--fg:#0e1a22;--fg-2:#364652;--muted:#5b6975;--border:#e2e7eb;--border-strong:#c6d0d7;--accent:#0a6c88;--accent-hover:#085a72;--accent-fg:#fff;--ring:#1588ab;--highlight:#e07a2c;--kiri-back:#0b7fa3;--kiri-back-deep:#075c78;--kiri-crest:#2fb3d6;--kiri-belly:#e8823a;--kiri-throat:#fbf8f3;--kiri-beak:#1d2a33;--kiri-eye:#0b141a;--kiri-feet:#d9573b;--kiri-perch:#c6d0d7;color-scheme:light}
@media (prefers-color-scheme:dark){:root{--bg:#0b1115;--surface:#11191f;--surface-3:#223039;--fg:#e6edf1;--fg-2:#bac6ce;--muted:#8b9aa5;--border:#1f2b33;--border-strong:#33434e;--accent:#3fb5d6;--accent-hover:#62c6e2;--accent-fg:#04161d;--ring:#62c6e2;--highlight:#f2994e;--kiri-back:#2aa7cc;--kiri-back-deep:#17789a;--kiri-crest:#74d3ec;--kiri-belly:#f0954a;--kiri-throat:#f4efe6;--kiri-beak:#5a6a75;--kiri-eye:#04161d;--kiri-feet:#e8735a;--kiri-perch:#33434e;color-scheme:dark}}
*{box-sizing:border-box}
html,body{margin:0;background:var(--bg);color:var(--fg)}
body{min-height:100vh;min-height:100dvh;display:flex;align-items:center;justify-content:center;padding:64px 16px;font-family:Inter,ui-sans-serif,system-ui,-apple-system,"Segoe UI",Roboto,"Helvetica Neue",Arial,sans-serif;-webkit-font-smoothing:antialiased;text-align:center}
main{width:100%;max-width:28rem;display:grid;justify-items:center;gap:20px}
.art{position:relative;display:grid;place-items:center}
.code{font-size:120px;font-weight:600;line-height:1;letter-spacing:-.04em;color:var(--surface-3);user-select:none}
.kiri{position:absolute;inset:0;margin:auto;overflow:visible}
.pill{display:inline-flex;align-items:center;gap:6px;margin:0;border:1px solid var(--border);border-radius:999px;background:var(--surface);padding:4px 12px;font-size:12px;font-weight:500;color:var(--fg-2)}
.dot{width:6px;height:6px;border-radius:50%;background:var(--highlight)}
h1{margin:0;font-size:28px;font-weight:600;letter-spacing:-.02em;text-wrap:balance}
p.lead{margin:8px 0 0;font-size:15px;line-height:1.5;color:var(--muted)}
.actions{display:flex;flex-wrap:wrap;gap:8px;justify-content:center}
.btn{display:inline-flex;align-items:center;justify-content:center;height:36px;padding:0 14px;border-radius:8px;font-size:14px;font-weight:500;text-decoration:none;border:1px solid var(--border);background:var(--surface);color:var(--fg);cursor:pointer;font-family:inherit}
.btn:hover{border-color:var(--border-strong)}
.btn.primary{background:var(--accent);border-color:transparent;color:var(--accent-fg)}
.btn.primary:hover{background:var(--accent-hover)}
.btn:focus-visible{outline:2px solid var(--ring);outline-offset:2px}
small{font-size:12px;color:var(--muted)}
@media (max-width:480px){.code{font-size:88px}h1{font-size:24px}}
button.btn{appearance:none}
.ref{font-family:ui-monospace,"SF Mono",Menlo,Consolas,monospace;font-size:11px;color:var(--muted)}`;

const KIRI = `<svg class="kiri" width="104" height="104" viewBox="0 0 120 120" role="img" aria-label="Kiri the kingfisher"><rect x="20" y="100" width="80" height="5" rx="2.5" fill="var(--kiri-perch)"/><path d="M43 84 L27 101 L37 103 L53 89 Z" fill="var(--kiri-back-deep)"/><path d="M55 93 v7 M63 93 v7" stroke="var(--kiri-feet)" stroke-width="3" stroke-linecap="round"/><ellipse cx="59" cy="72" rx="21" ry="24" fill="var(--kiri-belly)"/><path d="M39 60 C41 50 56 48 62 58 C66 68 60 84 46 93 C38 87 35 72 39 60 Z" fill="var(--kiri-back)"/><path d="M43 61 Q51 55 59 61" stroke="var(--kiri-crest)" stroke-width="2.5" fill="none" stroke-linecap="round"/><path d="M45 71 Q50 79 49 87" stroke="var(--kiri-back-deep)" stroke-width="2.5" fill="none" stroke-linecap="round"/><g transform="rotate(-8 62 50)"><circle cx="64" cy="42" r="17" fill="var(--kiri-back)"/><path d="M51 33 Q61 23 74 28" stroke="var(--kiri-crest)" stroke-width="3" fill="none" stroke-linecap="round"/><ellipse cx="70" cy="48" rx="8.5" ry="4.5" fill="var(--kiri-belly)"/><ellipse cx="54" cy="50" rx="4.5" ry="3.5" fill="var(--kiri-throat)"/><path d="M68 55 Q75 58 81 52 Q79 60 72 61 Q68 60 68 55 Z" fill="var(--kiri-throat)"/><path d="M79 38 L109 44.5 L79 47.5 Z" fill="var(--kiri-beak)"/><circle cx="69" cy="39" r="3.3" fill="var(--kiri-eye)"/><circle cx="70.2" cy="37.8" r="1" fill="var(--kiri-throat)"/></g><g fill="var(--kiri-crest)"><circle cx="88" cy="18" r="3"/><circle cx="98" cy="18" r="3" opacity=".7"/><circle cx="108" cy="18" r="3" opacity=".4"/></g></svg>`;

export default function GlobalError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  const primary = React.useRef<HTMLButtonElement>(null);
  React.useEffect(() => {
    console.error(error);
    primary.current?.focus();
  }, [error]);
  return (
    <html lang="en">
      <head>
        <meta name="robots" content="noindex" />
        <meta name="color-scheme" content="light dark" />
        <title>Something went wrong · Aayama</title>
        <style dangerouslySetInnerHTML={{ __html: CSS }} />
      </head>
      <body>
        <main aria-labelledby="t">
          <div className="art" aria-hidden="true">
            <span className="code">500</span>
            <span dangerouslySetInnerHTML={{ __html: KIRI }} />
          </div>
          <p className="pill"><span className="dot" />Error 500 · App error</p>
          <div>
            <h1 id="t">Aayama couldn&apos;t start</h1>
            <p className="lead">Something went wrong while loading the app. Try again; if it keeps happening, reload the page or come back in a few minutes.</p>
          </div>
          <div className="actions">
            <button ref={primary} type="button" className="btn primary" onClick={() => reset()}>Try again</button>
            {/* A full navigation, not next/link: the router may be what failed. */}
            {/* eslint-disable-next-line @next/next/no-html-link-for-pages */}
            <a className="btn" href="/">Go to Aayama home</a>
          </div>
          <small>If this keeps happening, contact your workspace admin.</small>
          {error.digest && <p className="ref">Reference: {error.digest}</p>}
        </main>
      </body>
    </html>
  );
}
