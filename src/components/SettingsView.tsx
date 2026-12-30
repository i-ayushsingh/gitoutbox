import { useCallback, useEffect, useState } from "react";
import {
  Sliders,
  GitBranch,
  CalendarClock,
  Zap,
  Bell,
  RefreshCw,
  SlidersHorizontal,
  Info,
  Check,
  X,
  Loader2,
  ExternalLink,
  ShieldCheck,
  Sparkles,
  Database,
  Pause,
  Play,
  FolderOpen,
  Download,
  RotateCcw,
  Trash2,
  Terminal,
  Palette,
} from "lucide-react";
import {
  type DensityMode,
  type MotionPreference,
  type TextScale,
  type ThemeChoice,
  useAppearance,
} from "../design-system/themes/themeEngine";
import {
  api,
  type AppPreferences,
  type GitCheck as GitCheckResult,
  type QueueItem,
  type ActivityEvent,
} from "../lib/ipc";
import { Button, Mono } from "./ui";

export type SettingsTab =
  | "general"
  | "appearance"
  | "git"
  | "scheduler"
  | "execution"
  | "notifications"
  | "updates"
  | "advanced"
  | "about";

const TABS: { id: SettingsTab; label: string; icon: typeof Sliders }[] = [
  { id: "general", label: "General", icon: Sliders },
  { id: "appearance", label: "Appearance", icon: Palette },
  { id: "git", label: "Git", icon: GitBranch },
  { id: "scheduler", label: "Scheduler", icon: CalendarClock },
  { id: "execution", label: "Execution", icon: Zap },
  { id: "notifications", label: "Notifications", icon: Bell },
  { id: "updates", label: "Updates", icon: RefreshCw },
  { id: "advanced", label: "Advanced", icon: SlidersHorizontal },
  { id: "about", label: "About", icon: Info },
];

const THEME_OPTIONS: { value: ThemeChoice; label: string; desc: string }[] = [
  {
    value: "graphite",
    label: "Graphite Dark",
    desc: "Balanced low-glare dark workspace (default)",
  },
  { value: "oled", label: "OLED Black", desc: "True black canvas for OLED displays" },
  { value: "light", label: "Light", desc: "Crisp daylight workspace" },
  { value: "system", label: "System", desc: "Matches Windows light or dark mode" },
];

const DENSITY_OPTIONS: { value: DensityMode; label: string; desc: string }[] = [
  { value: "comfortable", label: "Comfortable", desc: "Standard spacing and row heights" },
  { value: "compact", label: "Compact", desc: "Higher density for large queues" },
];

const MOTION_OPTIONS: { value: MotionPreference; label: string }[] = [
  { value: "system", label: "System" },
  { value: "full", label: "Full" },
  { value: "reduced", label: "Reduced" },
  { value: "off", label: "Off" },
];

const TEXT_SCALE_OPTIONS: { value: TextScale; label: string }[] = [
  { value: "90", label: "90%" },
  { value: "100", label: "100%" },
  { value: "110", label: "110%" },
  { value: "125", label: "125%" },
];

const EXECUTION_MODES = [
  { value: "commit_only", label: "Commit only", desc: "Local commits only, no push" },
  { value: "commit_and_push", label: "Commit & push", desc: "Commit and push immediately" },
  { value: "push_at_end", label: "Push at end", desc: "Push once after all finish" },
] as const;

const MISSED_POLICIES = [
  { value: "run_immediately", label: "Run immediately", desc: "Execute on startup" },
  { value: "skip", label: "Skip missed", desc: "Mark as skipped" },
  { value: "ask", label: "Ask me", desc: "Pause for review" },
  { value: "redistribute", label: "Redistribute", desc: "Shift gaps forward" },
] as const;

export function SettingsView({
  onReplayOnboarding,
}: {
  templates?: unknown[];
  onRefresh?: () => void;
  onCreate?: unknown;
  onUpdate?: unknown;
  onDuplicate?: unknown;
  onDelete?: unknown;
  onReplayOnboarding?: () => void;
}) {
  const { theme, density, motion, textScale, setTheme, setDensity, setMotion, setTextScale } =
    useAppearance();
  const [activeTab, setActiveTab] = useState<SettingsTab>("general");
  const [executionMode, setExecutionMode] = useState("commit_only");
  const [modeLoading, setModeLoading] = useState(true);
  const [missedPolicy, setMissedPolicy] = useState("run_immediately");
  const [policyLoading, setPolicyLoading] = useState(true);

  // Git check state
  const [gitCheck, setGitCheck] = useState<GitCheckResult | null>(null);
  const [gitCheckAttempted, setGitCheckAttempted] = useState(false);
  const [checkingGit, setCheckingGit] = useState(false);
  const [lastScanTime, setLastScanTime] = useState<string>("Just now");
  const [repoCount, setRepoCount] = useState<number>(0);

  // Scheduler & Queue metrics state
  const [schedulerPaused, setSchedulerPaused] = useState(false);
  const [scheduledItems, setScheduledItems] = useState<QueueItem[]>([]);
  const [recentEvents, setRecentEvents] = useState<ActivityEvent[]>([]);

  // Updates state
  const [autoUpdateCheck, setAutoUpdateCheck] = useState(
    () => localStorage.getItem("gitoutbox.auto_update_check") !== "0",
  );
  const [lastChecked, setLastChecked] = useState<string | null>(() =>
    localStorage.getItem("gitoutbox.last_checked_update"),
  );
  const [checkingUpdate, setCheckingUpdate] = useState(false);
  const [updateStatus, setUpdateStatus] = useState<"up_to_date" | "update_available" | "error">(
    "up_to_date",
  );
  const [latestVersion, setLatestVersion] = useState<{ tag: string; url: string } | null>(null);
  const [updateError, setUpdateError] = useState<string | null>(null);

  // General settings state
  const [autostart, setAutostart] = useState(
    () => localStorage.getItem("gitoutbox.autostart") === "1",
  );
  const [startMinimized, setStartMinimized] = useState(
    () => localStorage.getItem("gitoutbox.start_minimized") === "1",
  );
  const [closeToTray, setCloseToTray] = useState(
    () => localStorage.getItem("gitoutbox.close_to_tray") !== "0",
  );
  const [minimizeToTray, setMinimizeToTray] = useState(
    () => localStorage.getItem("gitoutbox.minimize_to_tray") === "1",
  );

  // Notifications toggles state
  const [notifyCommitSuccess, setNotifyCommitSuccess] = useState(
    () => localStorage.getItem("gitoutbox.notify_commit") !== "0",
  );
  const [notifyPushSuccess, setNotifyPushSuccess] = useState(
    () => localStorage.getItem("gitoutbox.notify_push") !== "0",
  );
  const [notifyFailure, setNotifyFailure] = useState(
    () => localStorage.getItem("gitoutbox.notify_failure") !== "0",
  );
  const [notifyMissed, setNotifyMissed] = useState(
    () => localStorage.getItem("gitoutbox.notify_missed") !== "0",
  );
  const [notifyUpdate, setNotifyUpdate] = useState(
    () => localStorage.getItem("gitoutbox.notify_update") !== "0",
  );

  // Advanced Export Logs Modal
  const [logsModalOpen, setLogsModalOpen] = useState(false);
  const [exportedLogs, setExportedLogs] = useState<string>("");

  useEffect(() => {
    api
      .getExecutionMode()
      .then((mode) => {
        setExecutionMode(mode);
        setModeLoading(false);
      })
      .catch(() => setModeLoading(false));

    api
      .getMissedSchedulePolicy()
      .then((policy) => {
        setMissedPolicy(policy);
        setPolicyLoading(false);
      })
      .catch(() => setPolicyLoading(false));

    api
      .getSchedulerPaused()
      .then((paused) => {
        setSchedulerPaused(paused);
      })
      .catch(() => {});

    api
      .listRepositories()
      .then((repos) => {
        setRepoCount(repos.length);
      })
      .catch(() => {});

    api
      .listAllScheduledItems()
      .then((items) => {
        setScheduledItems(items);
      })
      .catch(() => {});

    api
      .listActivityEvents(10)
      .then((events) => {
        setRecentEvents(events);
      })
      .catch(() => {});

    api
      .getAppPreferences()
      .then((prefs) => {
        setAutostart(prefs.autostart);
        setStartMinimized(prefs.start_minimized);
        setCloseToTray(prefs.close_to_tray);
        setMinimizeToTray(prefs.minimize_to_tray);
        setNotifyCommitSuccess(prefs.notify_commit);
        setNotifyPushSuccess(prefs.notify_push);
        setNotifyFailure(prefs.notify_failure);
        setNotifyMissed(prefs.notify_missed);
        setNotifyUpdate(prefs.notify_update);
      })
      .catch(() => {});
  }, []);

  const loadGitCheck = useCallback(() => {
    setCheckingGit(true);
    setGitCheckAttempted(true);
    const nowStr = new Date().toLocaleTimeString([], {
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
    setLastScanTime(nowStr);
    api
      .gitCheck()
      .then(setGitCheck)
      .catch(() => setGitCheck(null))
      .finally(() => setCheckingGit(false));
    api
      .listRepositories()
      .then((r) => setRepoCount(r.length))
      .catch(() => {});
  }, []);

  useEffect(() => {
    if (activeTab === "git" && !gitCheck && !checkingGit && !gitCheckAttempted) {
      loadGitCheck();
    }
  }, [activeTab, gitCheck, checkingGit, gitCheckAttempted, loadGitCheck]);

  useEffect(() => {
    if (activeTab !== "scheduler") return;
    const refreshSchedulerMetrics = () => {
      api
        .getSchedulerPaused()
        .then(setSchedulerPaused)
        .catch(() => {});
      api
        .listAllScheduledItems()
        .then(setScheduledItems)
        .catch(() => {});
      api
        .listActivityEvents(10)
        .then(setRecentEvents)
        .catch(() => {});
    };
    refreshSchedulerMetrics();
    const id = setInterval(refreshSchedulerMetrics, 3000);
    return () => clearInterval(id);
  }, [activeTab]);

  const handleModeChange = async (mode: string) => {
    const prev = executionMode;
    setExecutionMode(mode);
    try {
      await api.setExecutionMode(mode);
    } catch {
      setExecutionMode(prev);
    }
  };

  const handlePolicyChange = async (policy: string) => {
    const prev = missedPolicy;
    setMissedPolicy(policy);
    try {
      await api.setMissedSchedulePolicy(policy);
    } catch {
      setMissedPolicy(prev);
    }
  };

  const handleToggleSchedulerPaused = async () => {
    const next = !schedulerPaused;
    setSchedulerPaused(next);
    try {
      await api.setSchedulerPaused(next);
    } catch {
      setSchedulerPaused(!next);
    }
  };

  const handleCheckUpdate = async () => {
    setCheckingUpdate(true);
    setUpdateError(null);
    try {
      const res = await fetch(
        "https://api.github.com/repos/i-ayushsingh/gitoutbox/releases/latest",
        {
          headers: { Accept: "application/vnd.github+json" },
        },
      );
      if (!res.ok) {
        throw new Error(`HTTP ${res.status}`);
      }
      const data: { tag_name?: string; html_url?: string } = await res.json();
      const tag = data.tag_name?.trim() ?? "";
      const url = data.html_url || "https://github.com/i-ayushsingh/gitoutbox/releases/latest";
      const nowStr = new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
      const checkedLabel = `Today at ${nowStr}`;
      setLastChecked(checkedLabel);
      localStorage.setItem("gitoutbox.last_checked_update", checkedLabel);

      if (tag && tag !== "v0.2.2") {
        setUpdateStatus("update_available");
        setLatestVersion({ tag, url });
      } else {
        setUpdateStatus("up_to_date");
        setLatestVersion(null);
      }
    } catch (err) {
      setUpdateStatus("error");
      setLatestVersion(null);
      setUpdateError(err instanceof Error ? err.message : "Network error");
    } finally {
      setCheckingUpdate(false);
    }
  };

  const handleOpenAppData = async () => {
    try {
      await api.openAppDataDir();
    } catch (e) {
      alert(String(e));
    }
  };

  const handleExportLogs = async () => {
    try {
      const events = await api.listActivityEvents(100);
      const text = events
        .map(
          (e) =>
            `[${new Date(e.ts * 1000).toISOString()}] [${e.level.toUpperCase()}] ${e.event_type}: ${e.message}`,
        )
        .join("\n");
      setExportedLogs(text || "No activity events recorded.");
      setLogsModalOpen(true);
    } catch (e) {
      alert(String(e));
    }
  };

  const handleClearCache = () => {
    localStorage.removeItem("gitoutbox.last_view");
    loadGitCheck();
    alert("Cache cleared and metrics refreshed.");
  };

  const saveSetting = (key: string, val: string) => {
    localStorage.setItem(key, val);
  };

  const updateAppPreference = <K extends keyof AppPreferences>(key: K, value: boolean) => {
    const nextPrefs: AppPreferences = {
      autostart,
      start_minimized: startMinimized,
      close_to_tray: closeToTray,
      minimize_to_tray: minimizeToTray,
      notify_commit: notifyCommitSuccess,
      notify_push: notifyPushSuccess,
      notify_failure: notifyFailure,
      notify_missed: notifyMissed,
      notify_update: notifyUpdate,
      [key]: value,
    };

    switch (key) {
      case "autostart":
        setAutostart(value);
        saveSetting("gitoutbox.autostart", value ? "1" : "0");
        break;
      case "start_minimized":
        setStartMinimized(value);
        saveSetting("gitoutbox.start_minimized", value ? "1" : "0");
        break;
      case "close_to_tray":
        setCloseToTray(value);
        saveSetting("gitoutbox.close_to_tray", value ? "1" : "0");
        break;
      case "minimize_to_tray":
        setMinimizeToTray(value);
        saveSetting("gitoutbox.minimize_to_tray", value ? "1" : "0");
        break;
      case "notify_commit":
        setNotifyCommitSuccess(value);
        saveSetting("gitoutbox.notify_commit", value ? "1" : "0");
        break;
      case "notify_push":
        setNotifyPushSuccess(value);
        saveSetting("gitoutbox.notify_push", value ? "1" : "0");
        break;
      case "notify_failure":
        setNotifyFailure(value);
        saveSetting("gitoutbox.notify_failure", value ? "1" : "0");
        break;
      case "notify_missed":
        setNotifyMissed(value);
        saveSetting("gitoutbox.notify_missed", value ? "1" : "0");
        break;
      case "notify_update":
        setNotifyUpdate(value);
        saveSetting("gitoutbox.notify_update", value ? "1" : "0");
        break;
    }

    api.setAppPreferences(nextPrefs).catch(() => {});
  };

  // Next scheduled item calculation
  const upcomingItem = scheduledItems
    .filter((i) => i.status === "Scheduled" && i.scheduled_time)
    .sort((a, b) => (a.scheduled_time || 0) - (b.scheduled_time || 0))[0];

  const nextScheduledTimeStr = upcomingItem?.scheduled_time
    ? new Date(upcomingItem.scheduled_time * 1000).toLocaleString([], {
        dateStyle: "short",
        timeStyle: "short",
      })
    : "None queued";

  const executingItem = scheduledItems.find((i) =>
    ["Validating", "Staging", "Committing", "Pushing"].includes(i.status),
  );
  const lastEvent = recentEvents[0];
  const lastExecStr = lastEvent
    ? `${lastEvent.message} (${new Date(lastEvent.ts * 1000).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })})`
    : "None yet";

  return (
    <div className="flex h-full min-h-0 select-none bg-[var(--color-bg)]">
      {/* Category Sidebar */}
      <div className="w-48 shrink-0 border-r border-[var(--color-border)] bg-[var(--color-surface)] p-2">
        <div className="px-3 py-2 text-[10px] font-semibold uppercase tracking-wider text-[var(--color-faint)]">
          Preferences
        </div>
        <div className="flex flex-col gap-0.5">
          {TABS.map(({ id, label, icon: Icon }) => (
            <button
              key={id}
              type="button"
              onClick={() => setActiveTab(id)}
              className={`flex items-center gap-2.5 rounded-[var(--radius-control)] px-3 py-1.5 text-left text-xs transition-colors cursor-pointer ${
                activeTab === id
                  ? "bg-[var(--color-surface-2)] font-semibold text-[var(--color-text)]"
                  : "text-[var(--color-muted)] hover:bg-[var(--color-surface-2)] hover:text-[var(--color-text)]"
              }`}
            >
              <Icon
                className={`h-3.5 w-3.5 ${activeTab === id ? "text-[var(--color-accent)]" : ""}`}
              />
              <span>{label}</span>
            </button>
          ))}
        </div>
      </div>

      {/* Detail Content Panel */}
      <div className="min-w-0 flex-1 overflow-y-auto p-6 pb-20">
        {/* General */}
        {activeTab === "general" && (
          <div className="max-w-xl animate-fadeIn">
            <Header
              title="General Settings"
              desc="Configure desktop startup, system tray behavior, and window preferences."
            />

            <Section title="Startup & Window Behavior">
              <Row
                title="Launch with Windows"
                desc="Start GitOutbox automatically when Windows starts up"
              >
                <Toggle checked={autostart} onChange={(v) => updateAppPreference("autostart", v)} />
              </Row>
              <Row
                title="Start Minimized"
                desc="Launch minimized in system tray without opening window"
              >
                <Toggle
                  checked={startMinimized}
                  onChange={(v) => updateAppPreference("start_minimized", v)}
                />
              </Row>
              <Row
                title="Close to System Tray"
                desc="Closing application window keeps GitOutbox running in system tray"
              >
                <Toggle
                  checked={closeToTray}
                  onChange={(v) => updateAppPreference("close_to_tray", v)}
                />
              </Row>
              <Row
                title="Minimize to System Tray"
                desc="Minimizing application window hides window from taskbar"
              >
                <Toggle
                  checked={minimizeToTray}
                  onChange={(v) => updateAppPreference("minimize_to_tray", v)}
                />
              </Row>
            </Section>

            {onReplayOnboarding && (
              <Section title="Onboarding Guide">
                <Row
                  title="First-Launch Setup Wizard"
                  desc="Revisit the welcome checklist, system checks, and guide"
                >
                  <Button variant="default" onClick={onReplayOnboarding}>
                    <Sparkles className="h-3.5 w-3.5 mr-1 text-[var(--color-accent)]" /> Replay
                    Guide
                  </Button>
                </Row>
              </Section>
            )}
          </div>
        )}

        {/* Appearance */}
        {activeTab === "appearance" && (
          <div className="max-w-xl animate-fadeIn">
            <Header
              title="Appearance"
              desc="Customize theme, layout density, motion preference, and text scaling."
            />

            <Section title="Theme">
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 py-1">
                {THEME_OPTIONS.map((opt) => {
                  const selected = theme === opt.value;
                  return (
                    <button
                      key={opt.value}
                      type="button"
                      aria-pressed={selected}
                      onClick={() => setTheme(opt.value)}
                      className={`flex flex-col items-start rounded-[var(--radius-control)] border p-3 text-left transition-colors duration-[var(--duration-100)] cursor-pointer ${
                        selected
                          ? "border-[var(--color-brand)] bg-[var(--color-selected)]"
                          : "border-[var(--color-border)] bg-[var(--color-canvas)] hover:bg-[var(--color-hover)]"
                      }`}
                    >
                      <span className="text-[13px] font-medium text-[var(--color-text)]">
                        {opt.label}
                      </span>
                      <span className="mt-0.5 text-[11px] leading-4 text-[var(--color-secondary)]">
                        {opt.desc}
                      </span>
                    </button>
                  );
                })}
              </div>
            </Section>

            <Section title="Density">
              <div className="flex gap-2 py-1">
                {DENSITY_OPTIONS.map((opt) => {
                  const selected = density === opt.value;
                  return (
                    <button
                      key={opt.value}
                      type="button"
                      aria-pressed={selected}
                      onClick={() => setDensity(opt.value)}
                      className={`flex-1 rounded-[var(--radius-control)] border px-3 py-2 text-left transition-colors duration-[var(--duration-100)] cursor-pointer ${
                        selected
                          ? "border-[var(--color-brand)] bg-[var(--color-selected)]"
                          : "border-[var(--color-border)] bg-[var(--color-canvas)] hover:bg-[var(--color-hover)]"
                      }`}
                    >
                      <div className="text-[13px] font-medium text-[var(--color-text)]">
                        {opt.label}
                      </div>
                      <div className="mt-0.5 text-[11px] text-[var(--color-secondary)]">
                        {opt.desc}
                      </div>
                    </button>
                  );
                })}
              </div>
            </Section>

            <Section title="Motion & Text Scale">
              <Row
                title="Motion preference"
                desc="Controls UI transitions. System follows Windows reduced-motion settings."
              >
                <div className="inline-flex rounded-[var(--radius-control)] border border-[var(--color-border)] bg-[var(--color-canvas)] p-0.5">
                  {MOTION_OPTIONS.map((opt) => (
                    <button
                      key={opt.value}
                      type="button"
                      aria-pressed={motion === opt.value}
                      onClick={() => setMotion(opt.value)}
                      className={`rounded-[var(--radius-indicator)] px-2.5 py-1 text-[12px] font-medium transition-colors cursor-pointer ${
                        motion === opt.value
                          ? "bg-[var(--color-selected)] text-[var(--color-text)]"
                          : "text-[var(--color-secondary)] hover:text-[var(--color-text)]"
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </Row>
              <Row
                title="Text scale"
                desc="Scales interface typography relative to the default 100% size."
              >
                <div className="inline-flex rounded-[var(--radius-control)] border border-[var(--color-border)] bg-[var(--color-canvas)] p-0.5 tabular-nums">
                  {TEXT_SCALE_OPTIONS.map((opt) => (
                    <button
                      key={opt.value}
                      type="button"
                      aria-pressed={textScale === opt.value}
                      onClick={() => setTextScale(opt.value)}
                      className={`rounded-[var(--radius-indicator)] px-2.5 py-1 text-[12px] font-medium transition-colors cursor-pointer ${
                        textScale === opt.value
                          ? "bg-[var(--color-selected)] text-[var(--color-text)]"
                          : "text-[var(--color-secondary)] hover:text-[var(--color-text)]"
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </Row>
            </Section>
          </div>
        )}

        {/* Git */}
        {activeTab === "git" && (
          <div className="max-w-xl animate-fadeIn">
            <Header
              title="Git Management & Environment"
              desc="Status of local Git CLI binary, identity, and repository scanner."
            />

            <Section title="System Environment & Credentials">
              {checkingGit ? (
                <div className="flex items-center gap-2 p-3 text-xs text-[var(--color-muted)]">
                  <Loader2 className="h-4 w-4 animate-spin text-[var(--color-accent)]" /> Scanning
                  Git environment...
                </div>
              ) : gitCheck ? (
                <div className="divide-y divide-[var(--color-border)]">
                  <Row title="Git CLI Installed" desc="Local executable detection">
                    <HealthDot
                      status={gitCheck.installed ? "green" : "red"}
                      label={gitCheck.installed ? "Installed" : "Not Found"}
                    />
                  </Row>
                  <Row title="Git Executable Path" desc="Binary location on system PATH">
                    <Mono className="text-xs text-[var(--color-text)] truncate max-w-[220px]">
                      {gitCheck.git_path ?? "git"}
                    </Mono>
                  </Row>
                  <Row title="Git Version" desc="Installed version release string">
                    <Mono className="text-xs text-[var(--color-text)]">
                      {gitCheck.version ?? "Unknown"}
                    </Mono>
                  </Row>
                  <Row title="Authentication Status" desc="Git identity configuration state">
                    <HealthDot
                      status={gitCheck.user_name && gitCheck.user_email ? "green" : "yellow"}
                      label={
                        gitCheck.user_name && gitCheck.user_email
                          ? "Configured"
                          : "Identity Missing"
                      }
                    />
                  </Row>
                  <Row title="Current User (user.name)" desc="Global commit author name">
                    <Mono className="text-xs text-[var(--color-text)]">
                      {gitCheck.user_name ?? "Not configured"}
                    </Mono>
                  </Row>
                  <Row title="Git Email (user.email)" desc="Global commit author email">
                    <Mono className="text-xs text-[var(--color-text)]">
                      {gitCheck.user_email ?? "Not configured"}
                    </Mono>
                  </Row>
                  <Row title="Default Branch" desc="Global init.defaultBranch setting">
                    <Mono className="text-xs text-[var(--color-text)]">
                      {gitCheck.default_branch ?? "main"}
                    </Mono>
                  </Row>
                </div>
              ) : (
                <div className="p-3 text-xs text-[var(--color-danger)]">
                  Unable to inspect Git environment.
                </div>
              )}
            </Section>

            <Section title="Repository Scanner">
              <Row title="Scan Status" desc="Active tracked local repositories">
                <span className="text-xs font-semibold text-[var(--color-text)]">
                  {repoCount} {repoCount === 1 ? "repository" : "repositories"} tracked
                </span>
              </Row>
              <Row title="Last Scan" desc="Timestamp of previous environment scan">
                <span className="text-xs text-[var(--color-muted)]">{lastScanTime}</span>
              </Row>
            </Section>

            <div className="mt-4 flex justify-end">
              <Button variant="primary" onClick={loadGitCheck} disabled={checkingGit}>
                <RefreshCw className={`h-3.5 w-3.5 mr-1 ${checkingGit ? "animate-spin" : ""}`} />{" "}
                Rescan Environment
              </Button>
            </div>
          </div>
        )}

        {/* Scheduler */}
        {activeTab === "scheduler" && (
          <div className="max-w-xl animate-fadeIn">
            <Header
              title="Scheduler UX & Diagnostics"
              desc="Live background execution status, queue metrics, and retry policy."
            />

            <Section title="Scheduler Status & Controls">
              <Row
                title="Background Engine Status"
                desc="Current execution state of the Tokio background scheduler loop"
              >
                <HealthDot
                  status={schedulerPaused ? "yellow" : "green"}
                  label={schedulerPaused ? "Paused" : "Running"}
                />
              </Row>
              <Row
                title="Scheduler Power Toggle"
                desc={
                  schedulerPaused
                    ? "Resume automated commit execution"
                    : "Pause automated commit execution"
                }
              >
                <Button
                  variant={schedulerPaused ? "primary" : "default"}
                  onClick={handleToggleSchedulerPaused}
                >
                  {schedulerPaused ? (
                    <>
                      <Play className="h-3.5 w-3.5 mr-1" /> Resume Scheduler
                    </>
                  ) : (
                    <>
                      <Pause className="h-3.5 w-3.5 mr-1 text-[var(--color-warn)]" /> Pause
                      Scheduler
                    </>
                  )}
                </Button>
              </Row>
            </Section>

            <Section title="Live Execution Queue Metrics">
              <Row title="Pending Queue Count" desc="Scheduled commits waiting in queue">
                <Mono className="text-xs font-bold text-[var(--color-accent)]">
                  {scheduledItems.filter((i) => i.status === "Scheduled").length} pending
                </Mono>
              </Row>
              <Row title="Currently Executing Item" desc="Commit currently staging or executing">
                <span className="text-xs font-medium text-[var(--color-text)] truncate max-w-[200px]">
                  {executingItem ? executingItem.title : "Idle (None)"}
                </span>
              </Row>
              <Row title="Last Execution" desc="Result of most recent commit operation">
                <span className="text-xs text-[var(--color-muted)] truncate max-w-[220px]">
                  {lastExecStr}
                </span>
              </Row>
              <Row title="Next Scheduled Execution" desc="Upcoming commit execution time">
                <Mono className="text-xs text-[var(--color-text)]">{nextScheduledTimeStr}</Mono>
              </Row>
            </Section>

            <Section title="Automated Retry Policy">
              <Row title="Maximum Retries" desc="Push retry limit before pausing item">
                <Mono className="text-xs text-[var(--color-text)] font-medium">3 push retries</Mono>
              </Row>
              <Row title="Retry Delay Intervals" desc="Backoff intervals before pausing">
                <Mono className="text-[11px] text-[var(--color-muted)]">30s → 120s</Mono>
              </Row>
            </Section>
          </div>
        )}

        {/* Execution */}
        {activeTab === "execution" && (
          <div className="max-w-xl animate-fadeIn">
            <Header
              title="Execution Mode"
              desc="Controls how newly scheduled commits stage and push to upstream."
            />

            <Section title="Git Delivery Target">
              <div className="divide-y divide-[var(--color-border)]">
                {EXECUTION_MODES.map((mode) => (
                  <label
                    key={mode.value}
                    className="flex cursor-pointer items-center justify-between py-2.5 px-1 hover:bg-[var(--color-surface-2)] rounded px-2"
                  >
                    <div>
                      <div className="text-xs font-semibold text-[var(--color-text)]">
                        {mode.label}
                      </div>
                      <div className="text-[11px] text-[var(--color-faint)]">{mode.desc}</div>
                    </div>
                    <input
                      type="radio"
                      name="execution_mode"
                      value={mode.value}
                      checked={executionMode === mode.value}
                      onChange={() => handleModeChange(mode.value)}
                      disabled={modeLoading}
                      className="accent-[var(--color-accent)] cursor-pointer"
                    />
                  </label>
                ))}
              </div>
            </Section>
          </div>
        )}

        {/* Notifications */}
        {activeTab === "notifications" && (
          <div className="max-w-xl animate-fadeIn">
            <Header
              title="Desktop Notifications"
              desc="Enable or disable granular Windows toast notifications."
            />

            <Section title="Notification Events">
              <Row
                title="Commit Completed"
                desc="Notify when a local draft commit is successfully created"
              >
                <Toggle
                  checked={notifyCommitSuccess}
                  onChange={(v) => updateAppPreference("notify_commit", v)}
                />
              </Row>
              <Row title="Push Completed" desc="Notify when commits are pushed to remote upstream">
                <Toggle
                  checked={notifyPushSuccess}
                  onChange={(v) => updateAppPreference("notify_push", v)}
                />
              </Row>
              <Row
                title="Failed Execution"
                desc="Notify immediately if preflight checks, staging, or push fail"
              >
                <Toggle
                  checked={notifyFailure}
                  onChange={(v) => updateAppPreference("notify_failure", v)}
                />
              </Row>
              <Row
                title="Missed Schedules"
                desc="Notify if scheduled commits were missed while system was offline"
              >
                <Toggle
                  checked={notifyMissed}
                  onChange={(v) => updateAppPreference("notify_missed", v)}
                />
              </Row>
              <Row title="Update Available" desc="Notify when a new version of GitOutbox is ready">
                <Toggle
                  checked={notifyUpdate}
                  onChange={(v) => updateAppPreference("notify_update", v)}
                />
              </Row>
            </Section>
          </div>
        )}

        {/* Updates */}
        {activeTab === "updates" && (
          <div className="max-w-xl animate-fadeIn">
            <Header
              title="Software Updates"
              desc="Check for application updates and view current build details."
            />

            <Section title="Update Settings">
              <Row
                title="Automatically Check for Updates"
                desc="Check for new releases in the background periodically"
              >
                <Toggle
                  checked={autoUpdateCheck}
                  onChange={(v) => {
                    setAutoUpdateCheck(v);
                    saveSetting("gitoutbox.auto_update_check", v ? "1" : "0");
                  }}
                />
              </Row>
            </Section>

            <Section title="Version Metrics">
              <Row title="Current Version" desc="Installed desktop build">
                <Mono className="text-xs text-[var(--color-accent)] font-semibold">v0.2.2</Mono>
              </Row>
              <Row title="Last Checked" desc="Timestamp of previous update check">
                <span className="text-xs text-[var(--color-muted)]">{lastChecked ?? "Never"}</span>
              </Row>
              <Row title="Update Status" desc="Release check result">
                {updateStatus === "up_to_date" && <StatusBadge ok={true} text="Up to date" />}
                {updateStatus === "update_available" && latestVersion && (
                  <a
                    href={latestVersion.url}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1 rounded-full bg-[color-mix(in_srgb,var(--color-accent)_15%,transparent)] px-2.5 py-0.5 text-[10px] font-semibold text-[var(--color-accent)] border border-[color-mix(in_srgb,var(--color-accent)_30%,transparent)] hover:underline"
                  >
                    <span>Update available: {latestVersion.tag}</span>
                    <ExternalLink className="h-3 w-3" />
                  </a>
                )}
                {updateStatus === "error" && (
                  <StatusBadge
                    ok={false}
                    text={updateError ? `Check failed (${updateError})` : "Check failed"}
                  />
                )}
              </Row>
            </Section>

            <div className="mt-4 flex justify-end">
              <Button variant="default" onClick={handleCheckUpdate} disabled={checkingUpdate}>
                <RefreshCw className={`h-3.5 w-3.5 mr-1 ${checkingUpdate ? "animate-spin" : ""}`} />
                {checkingUpdate ? "Checking for updates..." : "Check for updates"}
              </Button>
            </div>
          </div>
        )}

        {/* Advanced */}
        {activeTab === "advanced" && (
          <div className="max-w-xl animate-fadeIn">
            <Header
              title="Advanced & Diagnostics"
              desc="Diagnostic tools, log exporting, and database storage actions."
            />

            <Section title="Diagnostics & Maintenance">
              <Row title="Export Activity Logs" desc="View or export formatted activity events log">
                <Button variant="default" onClick={handleExportLogs}>
                  <Download className="h-3.5 w-3.5 mr-1" /> Export Logs
                </Button>
              </Row>
              <Row
                title="Open App Logs Folder"
                desc="Reveal application logs directory in Windows Explorer"
              >
                <Button variant="default" onClick={handleOpenAppData}>
                  <FolderOpen className="h-3.5 w-3.5 mr-1" /> Open Logs Folder
                </Button>
              </Row>
              <Row
                title="Open Database Location"
                desc="Open %APPDATA%/app.gitoutbox.desktop in Explorer"
              >
                <Button variant="default" onClick={handleOpenAppData}>
                  <Database className="h-3.5 w-3.5 mr-1 text-[var(--color-accent)]" /> Open Database
                  Location
                </Button>
              </Row>
              <Row
                title="Reset Onboarding Wizard"
                desc="Clear onboarding status and restart initial wizard"
              >
                {onReplayOnboarding && (
                  <Button variant="default" onClick={onReplayOnboarding}>
                    <RotateCcw className="h-3.5 w-3.5 mr-1" /> Reset Onboarding
                  </Button>
                )}
              </Row>
              <Row
                title="Clear Local State Cache"
                desc="Reset transient UI cache and re-fetch metrics"
              >
                <Button variant="default" onClick={handleClearCache}>
                  <Trash2 className="h-3.5 w-3.5 mr-1 text-[var(--color-warn)]" /> Clear Cache
                </Button>
              </Row>
            </Section>

            <Section title="Missed Schedules Policy">
              <div className="divide-y divide-[var(--color-border)]">
                {MISSED_POLICIES.map((policy) => (
                  <label
                    key={policy.value}
                    className="flex cursor-pointer items-center justify-between py-2.5 px-1 hover:bg-[var(--color-surface-2)] rounded px-2"
                  >
                    <div>
                      <div className="text-xs font-semibold text-[var(--color-text)]">
                        {policy.label}
                      </div>
                      <div className="text-[11px] text-[var(--color-faint)]">{policy.desc}</div>
                    </div>
                    <input
                      type="radio"
                      name="missed_policy"
                      value={policy.value}
                      checked={missedPolicy === policy.value}
                      onChange={() => handlePolicyChange(policy.value)}
                      disabled={policyLoading}
                      className="accent-[var(--color-accent)] cursor-pointer"
                    />
                  </label>
                ))}
              </div>
            </Section>
          </div>
        )}

        {/* About */}
        {activeTab === "about" && (
          <div className="max-w-xl animate-fadeIn">
            <Header
              title="About GitOutbox"
              desc="Local-first Git commit scheduling desktop application."
            />

            <div className="mb-6 rounded-[var(--radius-panel)] border border-[var(--color-border)] bg-[var(--color-surface)] p-5">
              <div className="flex items-center gap-3 mb-3">
                <ShieldCheck className="h-6 w-6 text-[var(--color-accent)]" />
                <div>
                  <div className="text-sm font-bold text-[var(--color-text)]">
                    GitOutbox Desktop
                  </div>
                  <div className="text-xs text-[var(--color-muted)]">
                    Version 0.2.2 (Windows x64)
                  </div>
                </div>
              </div>
              <p className="text-xs text-[var(--color-muted)] leading-relaxed">
                Prepare work now. Ship it on your schedule.
                <br />
                GitOutbox is a privacy-first utility operating entirely on your local machine with
                your existing Git CLI and credentials.
              </p>
            </div>

            <Section title="Links & Guides">
              <Row
                title="Windows SmartScreen Guide"
                desc="Instructions for unsigned binary prompts"
              >
                <a
                  href="https://github.com/i-ayushsingh/gitoutbox/blob/main/docs/SMARTSCREEN_GUIDE.md"
                  target="_blank"
                  rel="noreferrer"
                  className="flex items-center gap-1 text-xs text-[var(--color-accent)] hover:underline"
                >
                  <span>Read Guide</span> <ExternalLink className="h-3 w-3" />
                </a>
              </Row>
              <Row title="GitHub Repository" desc="Open source project homepage">
                <a
                  href="https://github.com/i-ayushsingh/gitoutbox"
                  target="_blank"
                  rel="noreferrer"
                  className="flex items-center gap-1 text-xs text-[var(--color-accent)] hover:underline"
                >
                  <span>Repository</span> <ExternalLink className="h-3 w-3" />
                </a>
              </Row>
              <Row title="Release Notes & Changelog" desc="Version history and release updates">
                <a
                  href="https://github.com/i-ayushsingh/gitoutbox/blob/main/CHANGELOG.md"
                  target="_blank"
                  rel="noreferrer"
                  className="flex items-center gap-1 text-xs text-[var(--color-accent)] hover:underline"
                >
                  <span>Changelog</span> <ExternalLink className="h-3 w-3" />
                </a>
              </Row>
              <Row title="Report an Issue" desc="Bug reports and feature requests">
                <a
                  href="https://github.com/i-ayushsingh/gitoutbox/issues"
                  target="_blank"
                  rel="noreferrer"
                  className="flex items-center gap-1 text-xs text-[var(--color-accent)] hover:underline"
                >
                  <span>GitHub Issues</span> <ExternalLink className="h-3 w-3" />
                </a>
              </Row>
              <Row title="License" desc="MIT Open Source License">
                <a
                  href="https://github.com/i-ayushsingh/gitoutbox/blob/main/LICENSE"
                  target="_blank"
                  rel="noreferrer"
                  className="flex items-center gap-1 text-xs text-[var(--color-accent)] hover:underline"
                >
                  <span>MIT License</span> <ExternalLink className="h-3 w-3" />
                </a>
              </Row>
            </Section>
          </div>
        )}
      </div>

      {/* Export Logs Modal */}
      {logsModalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
          onClick={() => setLogsModalOpen(false)}
        >
          <div
            className="w-full max-w-lg rounded-[var(--radius-panel)] border border-[var(--color-border)] bg-[var(--color-surface)] p-5 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center gap-2 mb-3 text-sm font-semibold text-[var(--color-text)] border-b border-[var(--color-border)] pb-2">
              <Terminal className="h-4 w-4 text-[var(--color-accent)]" />
              Activity Log Export
            </div>
            <textarea
              readOnly
              value={exportedLogs}
              rows={12}
              className="w-full rounded-[var(--radius-control)] bg-[var(--color-surface-2)] border border-[var(--color-border)] p-3 font-[family-name:var(--font-mono)] text-[11px] text-[var(--color-text)] focus:outline-none"
            />
            <div className="mt-4 flex justify-end gap-2">
              <Button variant="ghost" onClick={() => setLogsModalOpen(false)}>
                Close
              </Button>
              <Button
                variant="primary"
                onClick={() => {
                  navigator.clipboard.writeText(exportedLogs);
                  alert("Logs copied to clipboard!");
                }}
              >
                Copy to Clipboard
              </Button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function Header({ title, desc }: { title: string; desc: string }) {
  return (
    <div className="mb-5 border-b border-[var(--color-border)] pb-3">
      <h1 className="text-base font-bold text-[var(--color-text)]">{title}</h1>
      <p className="text-xs text-[var(--color-muted)] mt-0.5">{desc}</p>
    </div>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="mb-6">
      <h2 className="mb-2 text-[10px] font-semibold uppercase tracking-wider text-[var(--color-faint)]">
        {title}
      </h2>
      <div className="rounded-[var(--radius-panel)] border border-[var(--color-border)] bg-[var(--color-surface)] p-3 divide-y divide-[var(--color-border)]">
        {children}
      </div>
    </div>
  );
}

function Row({
  title,
  desc,
  children,
}: {
  title: string;
  desc?: string;
  children: React.ReactNode;
}) {
  return (
    <div className="flex items-center justify-between py-2.5 first:pt-1 last:pb-1">
      <div className="pr-4 min-w-0 flex-1">
        <div className="text-xs font-semibold text-[var(--color-text)]">{title}</div>
        {desc && (
          <div className="text-[11px] text-[var(--color-muted)] mt-0.5 leading-snug">{desc}</div>
        )}
      </div>
      <div className="shrink-0">{children}</div>
    </div>
  );
}

function Toggle({ checked, onChange }: { checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <button
      type="button"
      onClick={() => onChange(!checked)}
      className={`relative inline-flex h-5 w-9 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors duration-200 ease-in-out focus:outline-none ${
        checked ? "bg-[var(--color-accent)]" : "bg-[var(--color-border-strong)]"
      }`}
    >
      <span
        className={`pointer-events-none inline-block h-4 w-4 transform rounded-full bg-white shadow ring-0 transition duration-200 ease-in-out ${
          checked ? "translate-x-4" : "translate-x-0"
        }`}
      />
    </button>
  );
}

function HealthDot({ status, label }: { status: "green" | "yellow" | "red"; label: string }) {
  const colors = {
    green: "bg-[var(--color-ok)] text-[var(--color-ok)]",
    yellow: "bg-[var(--color-warn)] text-[var(--color-warn)]",
    red: "bg-[var(--color-danger)] text-[var(--color-danger)]",
  }[status];

  return (
    <div className="inline-flex items-center gap-1.5 rounded-full bg-[var(--color-surface-2)] px-2.5 py-1 text-[11px] font-medium border border-[var(--color-border)]">
      <span className={`h-2 w-2 rounded-full ${colors}`} />
      <span className="text-[var(--color-text)]">{label}</span>
    </div>
  );
}

function StatusBadge({ ok, text }: { ok: boolean; text: string }) {
  return (
    <div
      className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-semibold ${
        ok
          ? "bg-[color-mix(in_srgb,var(--color-ok)_15%,transparent)] text-[var(--color-ok)] border border-[color-mix(in_srgb,var(--color-ok)_30%,transparent)]"
          : "bg-[color-mix(in_srgb,var(--color-danger)_15%,transparent)] text-[var(--color-danger)] border border-[color-mix(in_srgb,var(--color-danger)_30%,transparent)]"
      }`}
    >
      {ok ? <Check className="h-3 w-3" /> : <X className="h-3 w-3" />}
      <span>{text}</span>
    </div>
  );
}
