/** Client mirror of the server slugifier (apps/api core/slugs.py). Preview only: the server confirms the final URL. */

export const RESERVED_SLUGS = new Set([
  "api", "login", "logout", "join", "settings", "admin", "static", "today", "account", "new",
  "onboarding", "o", "w", "auth", "help", "_next",
]);

export function slugify(value: string, maxLen = 48): string {
  const ascii = value.normalize("NFKD").replace(/[\u0080-￿]/g, "");
  let s = ascii.replace(/[^a-zA-Z0-9]+/g, "-").replace(/^-+|-+$/g, "").toLowerCase();
  s = s.replace(/-{2,}/g, "-").slice(0, maxLen).replace(/^-+|-+$/g, "");
  return s || "untitled";
}

/** Slug the server would generate for a new workspace/organisation before uniqueness suffixes. */
export function previewSlug(name: string): string {
  const base = slugify(name);
  return RESERVED_SLUGS.has(base) ? `${base}-space` : base;
}

export function isValidSlug(value: string): boolean {
  return /^[a-z0-9]+(-[a-z0-9]+)*$/.test(value) && !RESERVED_SLUGS.has(value) && value.length <= 64;
}
