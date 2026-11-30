/** Turn Supabase's technical messages into something a first-time user can act on. */
export function friendlyAuthError(message: string, mode: "signin" | "signup"): string {
  const m = message.toLowerCase();
  if (m.includes("invalid login credentials")) return "That email and password don't match. Check them, or create an account.";
  if (m.includes("already registered") || m.includes("already been registered")) return "An account with this email already exists. Sign in instead.";
  if (m.includes("email not confirmed")) return "Please confirm your email first — check your inbox for the confirmation message.";
  if (m.includes("rate limit")) return "Too many attempts. Wait a minute and try again.";
  if (m.includes("password") && mode === "signup") return "Choose a stronger password (at least 8 characters).";
  return message;
}
