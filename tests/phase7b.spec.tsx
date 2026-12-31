import fs from "node:fs";
import path from "node:path";
import { render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { SettingsView } from "../src/components/SettingsView";
import { AppearanceProvider } from "../src/design-system/themes/themeEngine";
import { sanitizeDisplayText } from "../src/lib/sanitizeDisplay";

const mockGetDiagnosticsSummary = vi.fn();

vi.mock("../src/lib/ipc", async () => {
  const actual = await vi.importActual<typeof import("../src/lib/ipc")>("../src/lib/ipc");
  return {
    ...actual,
    api: {
      ...actual.api,
      getExecutionMode: vi.fn().mockResolvedValue("commit"),
      getMissedSchedulePolicy: vi.fn().mockResolvedValue("pause"),
      getSchedulerPaused: vi.fn().mockResolvedValue(false),
      listRepositories: vi.fn().mockResolvedValue([]),
      listAllScheduledItems: vi.fn().mockResolvedValue([]),
      listActivityEvents: vi.fn().mockResolvedValue([]),
      getAppPreferences: vi.fn().mockResolvedValue({
        autostart: false,
        start_minimized: false,
        close_to_tray: true,
        minimize_to_tray: true,
        notify_commit: true,
        notify_push: true,
        notify_failure: true,
        notify_missed: true,
        notify_update: false,
      }),
      gitCheck: vi.fn().mockResolvedValue({
        installed: true,
        version: "2.48.0",
        user_name: "Dev",
        user_email: "dev@example.invalid",
      }),
      getDiagnosticsSummary: (...args: unknown[]) => mockGetDiagnosticsSummary(...args),
    },
  };
});

describe("Phase 7B defensive security & sandbox UI", () => {
  it("strips BiDi override/isolate controls and ANSI escapes without damaging normal Unicode", () => {
    const hostile = "\u001b[31mfix\u001b[0m: report\u202Egpj.exe\u202C \u2066café\u2069 🚀";
    expect(sanitizeDisplayText(hostile)).toBe("fix: reportgpj.exe café 🚀");
    expect(sanitizeDisplayText("\u200E\u200F\u061Cclean")).toBe("clean");
    expect(sanitizeDisplayText("")).toBe("");
  });

  it("loads theme-boot.js externally with zero inline scripts in index.html", () => {
    const root = path.resolve(process.cwd());
    const indexHtml = fs.readFileSync(path.join(root, "index.html"), "utf-8");
    expect(indexHtml).toContain('<script src="/theme-boot.js"></script>');

    const scriptTags = [...indexHtml.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)];
    expect(scriptTags.length).toBeGreaterThanOrEqual(2);
    for (const [, attrs, body] of scriptTags) {
      expect(attrs).toMatch(/\bsrc=/i);
      expect(body.trim()).toBe("");
    }

    const themeBoot = fs.readFileSync(path.join(root, "public", "theme-boot.js"), "utf-8");
    expect(themeBoot).toContain("data-theme");
    expect(themeBoot).toContain("data-density");
    expect(themeBoot).toContain("data-motion");
  });

  it("defines explicit production CSP and least-privilege capabilities", () => {
    const root = path.resolve(process.cwd());
    const conf = JSON.parse(
      fs.readFileSync(path.join(root, "src-tauri", "tauri.conf.json"), "utf-8"),
    );
    const csp: string = conf.app.security.csp;
    expect(csp).toContain("default-src 'self'");
    expect(csp).toContain("script-src 'self'");
    expect(csp).not.toContain("script-src 'self' 'unsafe-inline'");
    expect(csp).not.toContain("unsafe-eval");
    expect(csp).toContain("connect-src ipc: http://ipc.localhost");

    const caps = JSON.parse(
      fs.readFileSync(path.join(root, "src-tauri", "capabilities", "default.json"), "utf-8"),
    );
    expect(caps.permissions).not.toContain("dialog:default");
    expect(caps.permissions).toContain("dialog:allow-open");
  });

  it("renders Test sandbox badge in Diagnostics when sandbox_mode is true", async () => {
    mockGetDiagnosticsSummary.mockResolvedValue({
      generated_at: 1_800_000_000,
      app_version: "0.2.2",
      os: "windows",
      arch: "x86_64",
      schema_version: 9,
      scheduler_paused: false,
      repository_count: 0,
      scheduled_jobs: 0,
      running_jobs: 0,
      push_pending_jobs: 0,
      uncertain_jobs: 0,
      uncertain_attempts: 0,
      snapshot_bytes: 0,
      snapshot_blobs: 0,
      recurring_rules: 0,
      sandbox_mode: true,
      log_excerpt: [],
      privacy_notice: "Local-only sanitized diagnostics.",
    });

    render(
      <AppearanceProvider>
        <SettingsView initialTab="diagnostics" repositories={[]} onRepositoriesChange={() => {}} />
      </AppearanceProvider>,
    );

    await waitFor(() => {
      expect(screen.getByTestId("sandbox-mode-badge")).toBeTruthy();
    });
    expect(screen.getByText(/isolated test sandbox/i)).toBeTruthy();
  });

  it("hides Test sandbox badge when sandbox_mode is false", async () => {
    mockGetDiagnosticsSummary.mockResolvedValue({
      generated_at: 1_800_000_000,
      app_version: "0.2.2",
      os: "windows",
      arch: "x86_64",
      schema_version: 9,
      scheduler_paused: false,
      repository_count: 0,
      scheduled_jobs: 0,
      running_jobs: 0,
      push_pending_jobs: 0,
      uncertain_jobs: 0,
      uncertain_attempts: 0,
      snapshot_bytes: 0,
      snapshot_blobs: 0,
      recurring_rules: 0,
      sandbox_mode: false,
      log_excerpt: [],
      privacy_notice: "Local-only sanitized diagnostics.",
    });

    render(
      <AppearanceProvider>
        <SettingsView initialTab="diagnostics" repositories={[]} onRepositoriesChange={() => {}} />
      </AppearanceProvider>,
    );

    await waitFor(() => {
      expect(mockGetDiagnosticsSummary).toHaveBeenCalled();
    });
    expect(screen.queryByTestId("sandbox-mode-badge")).toBeNull();
  });
});
