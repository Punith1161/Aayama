"use client";
import * as React from "react";
import { AuthGate } from "@/components/auth-gate";

/** Onboarding needs a session but must never bounce to itself. */
export default function OnboardingLayout({ children }: { children: React.ReactNode }) {
  return <AuthGate>{children}</AuthGate>;
}
