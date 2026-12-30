import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  APPEARANCE_STORAGE_KEYS,
  AppearanceProvider,
  resolveTheme,
  useAppearance,
} from "../src/design-system/themes/themeEngine";

function mockMatchMedia(prefersDark: boolean, prefersReduced = false) {
  const listeners = new Map<string, Array<(e: MediaQueryListEvent) => void>>();
  Object.defineProperty(window, "matchMedia", {
    writable: true,
    value: vi.fn((query: string) => ({
      matches: query.includes("prefers-color-scheme")
        ? prefersDark
        : query.includes("prefers-reduced-motion")
          ? prefersReduced
          : false,
      media: query,
      onchange: null,
      addEventListener: (_: string, cb: (e: MediaQueryListEvent) => void) => {
        const list = listeners.get(query) ?? [];
        list.push(cb);
        listeners.set(query, list);
      },
      removeEventListener: (_: string, cb: (e: MediaQueryListEvent) => void) => {
        const list = listeners.get(query) ?? [];
        listeners.set(
          query,
          list.filter((fn) => fn !== cb),
        );
      },
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  });
}

function Probe() {
  const {
    theme,
    resolvedTheme,
    density,
    motion,
    textScale,
    setTheme,
    setDensity,
    setMotion,
    setTextScale,
  } = useAppearance();
  return (
    <div>
      <span data-testid="theme">{theme}</span>
      <span data-testid="resolved">{resolvedTheme}</span>
      <span data-testid="density">{density}</span>
      <span data-testid="motion">{motion}</span>
      <span data-testid="scale">{textScale}</span>
      <button type="button" onClick={() => setTheme("oled")}>
        OLED
      </button>
      <button type="button" onClick={() => setTheme("light")}>
        Light
      </button>
      <button type="button" onClick={() => setTheme("system")}>
        System
      </button>
      <button type="button" onClick={() => setDensity("compact")}>
        Compact
      </button>
      <button type="button" onClick={() => setMotion("reduced")}>
        Reduced
      </button>
      <button type="button" onClick={() => setTextScale("110")}>
        Scale110
      </button>
    </div>
  );
}

describe("themeEngine", () => {
  beforeEach(() => {
    localStorage.clear();
    mockMatchMedia(true, false);
  });

  it("maps system theme to graphite in dark mode and light in light mode", () => {
    expect(resolveTheme("system", true)).toBe("graphite");
    expect(resolveTheme("system", false)).toBe("light");
    expect(resolveTheme("oled", false)).toBe("oled");
    expect(resolveTheme("graphite", false)).toBe("graphite");
  });

  it("defaults to graphite/comfortable/system/100 and persists changes", async () => {
    const user = userEvent.setup();
    render(
      <AppearanceProvider>
        <Probe />
      </AppearanceProvider>,
    );

    expect(screen.getByTestId("theme")).toHaveTextContent("graphite");
    expect(document.documentElement.getAttribute("data-theme")).toBe("graphite");
    expect(document.documentElement.getAttribute("data-density")).toBe("comfortable");

    await user.click(screen.getByRole("button", { name: "OLED" }));
    expect(document.documentElement.getAttribute("data-theme")).toBe("oled");
    expect(localStorage.getItem(APPEARANCE_STORAGE_KEYS.theme)).toBe("oled");

    await user.click(screen.getByRole("button", { name: "Light" }));
    expect(document.documentElement.getAttribute("data-theme")).toBe("light");
    expect(document.documentElement.style.colorScheme).toBe("light");

    await user.click(screen.getByRole("button", { name: "Compact" }));
    expect(document.documentElement.getAttribute("data-density")).toBe("compact");
    expect(localStorage.getItem(APPEARANCE_STORAGE_KEYS.density)).toBe("compact");

    await user.click(screen.getByRole("button", { name: "Reduced" }));
    expect(document.documentElement.getAttribute("data-motion")).toBe("reduced");
    expect(localStorage.getItem(APPEARANCE_STORAGE_KEYS.motion)).toBe("reduced");

    await user.click(screen.getByRole("button", { name: "Scale110" }));
    expect(document.documentElement.getAttribute("data-text-scale")).toBe("110");
    expect(localStorage.getItem(APPEARANCE_STORAGE_KEYS.textScale)).toBe("110");
  });

  it("resolves persisted system preference against OS color scheme", () => {
    localStorage.setItem(APPEARANCE_STORAGE_KEYS.theme, "system");
    mockMatchMedia(false, false);

    render(
      <AppearanceProvider>
        <Probe />
      </AppearanceProvider>,
    );

    expect(screen.getByTestId("theme")).toHaveTextContent("system");
    expect(screen.getByTestId("resolved")).toHaveTextContent("light");
    expect(document.documentElement.getAttribute("data-theme")).toBe("light");
  });
});
