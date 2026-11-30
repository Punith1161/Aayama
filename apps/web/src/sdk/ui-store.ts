"use client";
import { create } from "zustand";
import { persist } from "zustand/middleware";

/** UI-only state (§13: Zustand for UI, TanStack Query for server data). */
interface UiPrefs {
  theme: "system" | "light" | "dark";
  picoEnabled: boolean;
  commandOpen: boolean;
  setTheme: (t: UiPrefs["theme"]) => void;
  setPico: (on: boolean) => void;
  setCommandOpen: (open: boolean) => void;
}

export const useUi = create<UiPrefs>()(
  persist(
    (set) => ({
      theme: "system",
      picoEnabled: true,
      commandOpen: false,
      setTheme: (theme) => set({ theme }),
      setPico: (picoEnabled) => set({ picoEnabled }),
      setCommandOpen: (commandOpen) => set({ commandOpen }),
    }),
    { name: "aayama.ui", partialize: (s) => ({ theme: s.theme, picoEnabled: s.picoEnabled }) },
  ),
);
