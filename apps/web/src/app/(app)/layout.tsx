"use client";
import * as React from "react";
import { AuthGate } from "@/components/auth-gate";

/** Signed-in app: no session → /login; no workspace yet → /onboarding. */
export default function AppLayout({ children }: { children: React.ReactNode }) {
  return <AuthGate redirectToOnboarding>{children}</AuthGate>;
}
