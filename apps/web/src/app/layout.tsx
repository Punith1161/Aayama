import type { Metadata, Viewport } from "next";
import "./globals.css";
import { Providers } from "@/components/providers";

export const metadata: Metadata = {
  title: { default: "Aayama", template: "%s · Aayama" },
  description: "Your workspaces for work, money and life — with the modules you choose.",
  metadataBase: new URL(process.env.NEXT_PUBLIC_SITE_URL ?? "http://localhost:3000"),
};

export const viewport: Viewport = {
  // Mirrors --bg in globals.css (light / dark).
  themeColor: [{ media: "(prefers-color-scheme: light)", color: "#f6f8f9" }, { media: "(prefers-color-scheme: dark)", color: "#0b1115" }],
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" suppressHydrationWarning>
      <body className="min-h-dvh bg-[var(--bg)] font-sans text-[var(--fg)] antialiased">
        <a href="#main" className="sr-only focus:not-sr-only focus:fixed focus:left-2 focus:top-2 focus:z-[100] focus:rounded-[var(--radius-md)] focus:border focus:border-[var(--border)] focus:bg-[var(--surface)] focus:px-3 focus:py-2 focus:text-sm focus:font-medium focus:shadow-[var(--shadow-md)]">Skip to content</a>
        <Providers>{children}</Providers>
      </body>
    </html>
  );
}
