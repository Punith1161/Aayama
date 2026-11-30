"use client";
import { create } from "zustand";
import { persist } from "zustand/middleware";

/** UI-only state (§13: Zustand for UI, TanStack Query for server data). */
interface UiPrefs {
  theme: "system" | "light" | "dark";
  kiriEnabled: boolean;
  commandOpen: boolean;
  setTheme: (t: UiPrefs["theme"]) => void;
  setKiri: (on: boolean) => void;
  setCommandOpen: (open: boolean) => void;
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
    }),
    { name: "aayama.ui", partialize: (s) => ({ theme: s.theme, kiriEnabled: s.kiriEnabled }) },
  ),
);
