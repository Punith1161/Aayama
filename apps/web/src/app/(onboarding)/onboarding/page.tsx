"use client";
import * as React from "react";
import { OnboardingWizard } from "@/components/onboarding/wizard";

export default function OnboardingPage() {
  return <React.Suspense fallback={null}><OnboardingWizard /></React.Suspense>;
}
