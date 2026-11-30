/** Join codes look like `CFO-7K3Q-9XF2`: 3-letter org prefix + 8 chars from an unambiguous alphabet (§3). */

export const CODE_ALPHABET = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ"; // no 0/O/1/I
const RAW_LEN = 11;

/** Uppercase, strip separators, and insert hyphens as the user types: "cfo7k3q9xf2" → "CFO-7K3Q-9XF2". */
export function formatJoinCode(input: string): string {
  const raw = input.toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, RAW_LEN);
  const parts = [raw.slice(0, 3), raw.slice(3, 7), raw.slice(7, 11)].filter(Boolean);
  return parts.join("-");
}

/** True when the code has the full shape (the server still decides whether it is valid). */
export function isCompleteJoinCode(code: string): boolean {
  return /^[A-Z]{3}-[2-9A-HJ-NP-Z]{4}-[2-9A-HJ-NP-Z]{4}$/.test(code);
}

/** Characters after the prefix that can never appear in a code (0, O, 1, I). */
export function ambiguousChars(code: string): string[] {
  const body = code.replace(/-/g, "").slice(3);
  return [...new Set(body.split("").filter((c) => !CODE_ALPHABET.includes(c)))];
}

/** Pull a code out of a pasted URL or text (`https://…/join/CFO-7K3Q-9XF2`). */
export function extractJoinCode(text: string): string {
  const m = text.match(/[A-Za-z]{3}-?[A-Za-z0-9]{4}-?[A-Za-z0-9]{4}(?![A-Za-z0-9])/);
  return formatJoinCode(m ? m[0] : text);
}
