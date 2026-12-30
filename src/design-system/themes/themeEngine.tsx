import { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";

export type ThemeChoice = "graphite" | "oled" | "light" | "system";
export type ResolvedTheme = "graphite" | "oled" | "light";
export type DensityMode = "comfortable" | "compact";
export type MotionPreference = "system" | "full" | "reduced" | "off";
export type TextScale = "90" | "100" | "110" | "125";

export const APPEARANCE_STORAGE_KEYS = {
  theme: "gitoutbox.theme",
  density: "gitoutbox.density",
  motion: "gitoutbox.motion",
  textScale: "gitoutbox.text_scale",
} as const;

const VALID_THEMES = new Set<ThemeChoice>(["graphite", "oled", "light", "system"]);
const VALID_DENSITIES = new Set<DensityMode>(["comfortable", "compact"]);
const VALID_MOTIONS = new Set<MotionPreference>(["system", "full", "reduced", "off"]);
const VALID_SCALES = new Set<TextScale>(["90", "100", "110", "125"]);

function safeRead<T extends string>(key: string, valid: Set<T>, fallback: T): T {
  try {
    const raw = localStorage.getItem(key) as T | null;
    if (raw && valid.has(raw)) return raw;
  } catch {}
  return fallback;
}

function safeWrite(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {}
}

export function getSystemPrefersDark(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return true;
  }
  return window.matchMedia("(prefers-color-scheme: dark)").matches;
}

export function getSystemPrefersReducedMotion(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return false;
  }
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

export function resolveTheme(theme: ThemeChoice, systemPrefersDark: boolean): ResolvedTheme {
  if (theme === "system") {
    return systemPrefersDark ? "graphite" : "light";
  }
  return theme;
}

export function applyAppearanceToDocument(opts: {
  resolvedTheme: ResolvedTheme;
  density: DensityMode;
  motion: MotionPreference;
  textScale: TextScale;
}): void {
  if (typeof document === "undefined") return;
  const root = document.documentElement;
  root.setAttribute("data-theme", opts.resolvedTheme);
  root.setAttribute("data-density", opts.density);
  root.setAttribute("data-motion", opts.motion);
  root.setAttribute("data-text-scale", opts.textScale);
  root.classList.toggle("dark", opts.resolvedTheme !== "light");
  root.style.colorScheme = opts.resolvedTheme === "light" ? "light" : "dark";
}

export interface AppearanceState {
  theme: ThemeChoice;
  resolvedTheme: ResolvedTheme;
  density: DensityMode;
  motion: MotionPreference;
  textScale: TextScale;
  effectiveReducedMotion: boolean;
  setTheme: (theme: ThemeChoice) => void;
  setDensity: (density: DensityMode) => void;
  setMotion: (motion: MotionPreference) => void;
  setTextScale: (scale: TextScale) => void;
}

const AppearanceContext = createContext<AppearanceState | null>(null);

export function AppearanceProvider({ children }: { children: React.ReactNode }) {
  const [theme, setThemeState] = useState<ThemeChoice>(() =>
    safeRead(APPEARANCE_STORAGE_KEYS.theme, VALID_THEMES, "graphite"),
  );
  const [density, setDensityState] = useState<DensityMode>(() =>
    safeRead(APPEARANCE_STORAGE_KEYS.density, VALID_DENSITIES, "comfortable"),
  );
  const [motion, setMotionState] = useState<MotionPreference>(() =>
    safeRead(APPEARANCE_STORAGE_KEYS.motion, VALID_MOTIONS, "system"),
  );
  const [textScale, setTextScaleState] = useState<TextScale>(() =>
    safeRead(APPEARANCE_STORAGE_KEYS.textScale, VALID_SCALES, "100"),
  );
  const [systemDark, setSystemDark] = useState<boolean>(() => getSystemPrefersDark());
  const [systemReduced, setSystemReduced] = useState<boolean>(() =>
    getSystemPrefersReducedMotion(),
  );

  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return;
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    const onChange = (e: MediaQueryListEvent) => setSystemDark(e.matches);
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);

  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return;
    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    const onChange = (e: MediaQueryListEvent) => setSystemReduced(e.matches);
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);

  const resolvedTheme = useMemo(() => resolveTheme(theme, systemDark), [theme, systemDark]);

  const effectiveReducedMotion =
    motion === "reduced" || motion === "off" || (motion === "system" && systemReduced);

  useEffect(() => {
    applyAppearanceToDocument({ resolvedTheme, density, motion, textScale });
  }, [resolvedTheme, density, motion, textScale]);

  const setTheme = useCallback((next: ThemeChoice) => {
    setThemeState(next);
    safeWrite(APPEARANCE_STORAGE_KEYS.theme, next);
  }, []);

  const setDensity = useCallback((next: DensityMode) => {
    setDensityState(next);
    safeWrite(APPEARANCE_STORAGE_KEYS.density, next);
  }, []);

  const setMotion = useCallback((next: MotionPreference) => {
    setMotionState(next);
    safeWrite(APPEARANCE_STORAGE_KEYS.motion, next);
  }, []);

  const setTextScale = useCallback((next: TextScale) => {
    setTextScaleState(next);
    safeWrite(APPEARANCE_STORAGE_KEYS.textScale, next);
  }, []);

  const value = useMemo<AppearanceState>(
    () => ({
      theme,
      resolvedTheme,
      density,
      motion,
      textScale,
      effectiveReducedMotion,
      setTheme,
      setDensity,
      setMotion,
      setTextScale,
    }),
    [
      theme,
      resolvedTheme,
      density,
      motion,
      textScale,
      effectiveReducedMotion,
      setTheme,
      setDensity,
      setMotion,
      setTextScale,
    ],
  );

  return <AppearanceContext.Provider value={value}>{children}</AppearanceContext.Provider>;
}

export function useAppearance(): AppearanceState {
  const ctx = useContext(AppearanceContext);
  if (ctx) return ctx;
  // Safe fallback for isolated unit tests that render a component without AppearanceProvider.
  const systemDark = getSystemPrefersDark();
  return {
    theme: "graphite",
    resolvedTheme: resolveTheme("graphite", systemDark),
    density: "comfortable",
    motion: "system",
    textScale: "100",
    effectiveReducedMotion: getSystemPrefersReducedMotion(),
    setTheme: () => {},
    setDensity: () => {},
    setMotion: () => {},
    setTextScale: () => {},
  };
}
