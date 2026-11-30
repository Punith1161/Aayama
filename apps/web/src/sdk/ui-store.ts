"use client";
import { create } from "zustand";
import { persist } from "zustand/middleware";

/** UI-only state (Zustand for UI, TanStack Query for server data). */
interface UiPrefs {
  theme: "system" | "light" | "dark";
  kiriEnabled: boolean;
  commandOpen: boolean;
  setTheme: (t: UiPrefs["theme"]) => void;
  setKiri: (on: boolean) => void;
  setCommandOpen: (open: boolean) => void;
  /** Set by the palette's /customize; the dashboard enters customize mode and clears it. */
  customizeRequested: boolean;
  setCustomizeRequested: (on: boolean) => void;
}

export const useUi = create<UiPrefs>()(
  persist(
    (set) => ({
      theme: "system",
      kiriEnabled: true,
      commandOpen: false,
      setTheme: (theme) => set({ theme }),
      setKiri: (kiriEnabled) => set({ kiriEnabled }),
      setCommandOpen: (commandOpen) => set({ commandOpen }),
      customizeRequested: false,
      setCustomizeRequested: (customizeRequested) => set({ customizeRequested }),
    }),
    { name: "aayama.ui", partialize: (s) => ({ theme: s.theme, kiriEnabled: s.kiriEnabled }) },
  ),
);

/** Celebration bus behind `celebrate()`: a sequence number the app-level layer reacts to, throttled. */
export const CELEBRATE_THROTTLE_MS = 20_000;
export const useCelebration = create<{ seq: number; last: number; fire: () => boolean }>((set, get) => ({
  seq: 0,
  last: -Infinity,
  fire: () => {
    const now = Date.now();
    if (now - get().last < CELEBRATE_THROTTLE_MS) return false;
    set({ seq: get().seq + 1, last: now });
    return true;
  },
}));
