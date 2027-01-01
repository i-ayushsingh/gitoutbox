import { open } from "@tauri-apps/plugin-dialog";
import {
  Bell,
  CalendarClock,
  Check,
  Copy,
  Database,
  ExternalLink,
  FolderGit2,
  FolderOpen,
  GitBranch,
  Info,
  Keyboard,
  Loader2,
  Palette,
  Pause,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  Stethoscope,
  Terminal,
  Trash2,
  X,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  type DensityMode,
  type MotionPreference,
  type TextScale,
  type ThemeChoice,
  type TimeFormat,
  useAppearance,
} from "../design-system/themes/themeEngine";
import {
  formatDateTime,
  formatDeliveryModeLabel,
  formatStatusLabel,
  isAttentionStatus,
  isPushPendingStatus,
} from "../features/scheduling/scheduleUtils";
import { KEYBOARD_SHORTCUTS } from "../features/shortcuts/shortcuts";
import {
  type ActivityEvent,
  type AppPreferences,
  api,
  type DiagnosticsBundle,
  type GitCheck as GitCheckResult,
  type QueueItem,
  type Repository,
  type SnapshotStorageUsage,
} from "../lib/ipc";
import { cn } from "../lib/utils";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  Badge,
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  IconButton,
  Input,
  KeyboardShortcut,
  Mono,
  SearchInput,
  Switch,
} from "./ui";

export type SettingsTab =
  | "general"
  | "appearance"
  | "repositories"
  | "git"
  | "scheduling"
  | "notifications"
  | "safety"
  | "shortcuts"
  | "storage"
  | "diagnostics"
  | "about";

interface TabDef {
  id: SettingsTab;
  label: string;
  icon: typeof SlidersHorizontal;
  keywords: string;
}

const TABS: TabDef[] = [
  {
    id: "general",
    label: "General",
    icon: SlidersHorizontal,
    keywords: "startup windows tray launch minimized onboarding guide",
  },
  {
    id: "appearance",
    label: "Appearance",
    icon: Palette,
    keywords:
      "theme graphite oled light system density compact comfortable motion animation text scale font time format 12h 24h reset defaults",
  },
  {
    id: "repositories",
    label: "Repositories",
    icon: FolderGit2,
    keywords: "repo folder add remove explorer refresh path",
  },
  {
    id: "git",
    label: "Git",
    icon: GitBranch,
    keywords: "cli version path user name email branch environment check rescan",
  },
  {
    id: "scheduling",
    label: "Scheduling",
    icon: CalendarClock,
    keywords:
      "delivery mode commit only push at end missed policy skip ask redistribute retry scheduler pause resume",
  },
  {
    id: "notifications",
    label: "Notifications",
    icon: Bell,
    keywords: "toast desktop alerts commit push failure missed update",
  },
  {
    id: "safety",
    label: "Safety",
    icon: ShieldCheck,
    keywords:
      "invariants staging literal pathspecs fingerprints hooks telemetry privacy credentials",
  },
  {
    id: "shortcuts",
    label: "Keyboard shortcuts",
    icon: Keyboard,
    keywords: "hotkeys keybindings ctrl k f b 1 2 3 escape",
  },
  {
    id: "storage",
    label: "Data & storage",
    icon: Database,
    keywords: "sqlite appdata database directory folder cache reset",
  },
  {
    id: "diagnostics",
    label: "Diagnostics",
    icon: Stethoscope,
    keywords: "logs export copy summary redacted troubleshooting version",
  },
  {
    id: "about",
    label: "About",
    icon: Info,
    keywords: "version 0.2.2 mit license github issues changelog smartscreen updates",
  },
];

const THEME_OPTIONS: {
  value: ThemeChoice;
  label: string;
  desc: string;
  preview: { bg: string; rail: string; panel: string; accent: string; line: string };
}[] = [
  {
    value: "graphite",
    label: "Graphite",
    desc: "Low-glare dark workspace (default)",
    preview: {
      bg: "#0B0C0E",
      rail: "#121316",
      panel: "#191A1E",
      accent: "#637BFF",
      line: "#2E3037",
    },
  },
  {
    value: "oled",
    label: "OLED",
    desc: "True black canvas for OLED displays",
    preview: {
      bg: "#000000",
      rail: "#060607",
      panel: "#0E0F11",
      accent: "#7187FF",
      line: "#23252A",
    },
  },
  {
    value: "light",
    label: "Light",
    desc: "Crisp daylight workspace",
    preview: {
      bg: "#F3F4F6",
      rail: "#FFFFFF",
      panel: "#FFFFFF",
      accent: "#4B61E5",
      line: "#E2E4E9",
    },
  },
  {
    value: "system",
    label: "System",
    desc: "Follows Windows light or dark mode",
    preview: {
      bg: "#16181D",
      rail: "#F3F4F6",
      panel: "#21232A",
      accent: "#637BFF",
      line: "#3A3D47",
    },
  },
];

const DENSITY_OPTIONS: { value: DensityMode; label: string; desc: string }[] = [
  { value: "comfortable", label: "Comfortable", desc: "Balanced row height and breathing room" },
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

const TIME_FORMAT_OPTIONS: { value: TimeFormat; label: string }[] = [
  { value: "system", label: "System" },
  { value: "12h", label: "12-hour" },
  { value: "24h", label: "24-hour" },
];

const EXECUTION_MODES = [
  {
    value: "commit_only",
    label: "Commit only",
    desc: "Creates local commits only. Nothing is pushed to any remote.",
  },
  {
    value: "commit_and_push",
    label: "Commit & push",
    desc: "Pushes each commit immediately after it succeeds. Push failures pause in Push pending.",
  },
  {
    value: "push_at_end",
    label: "Push at end",
    desc: "Commits all due items locally, then pushes once. May include other outgoing branch commits.",
  },
] as const;

const MISSED_POLICIES = [
  {
    value: "run_immediately",
    label: "Run immediately",
    desc: "Execute overdue scheduled items as soon as GitOutbox starts.",
  },
  {
    value: "skip",
    label: "Skip missed",
    desc: "Mark missed items as skipped without executing them.",
  },
  {
    value: "ask",
    label: "Ask me",
    desc: "Pause missed items so you can review and decide before anything runs.",
  },
  {
    value: "redistribute",
    label: "Redistribute",
    desc: "Shift missed deliveries forward while keeping relative spacing.",
  },
] as const;

const SAFETY_INVARIANTS = [
  {
    title: "Exact file staging only",
    desc: "Scheduled execution stages only explicitly assigned paths with --literal-pathspecs. It never runs git add . or git add -A.",
  },
  {
    title: "Pre-stage and post-stage verification",
    desc: "Staged paths (--no-renames) must match assigned paths exactly. Unrelated pre-staged changes cause an immediate pause.",
  },
  {
    title: "File fingerprint protection",
    desc: "Content fingerprints are checked before execution and after staging. Any unexpected disk edit pauses without committing.",
  },
  {
    title: "Branch and repo-state guards",
    desc: "Current symbolic-ref must match the target branch. Merges, rebases, cherry-picks, bisects, and index.lock pause execution.",
  },
  {
    title: "No destructive automation",
    desc: "GitOutbox never force-pushes, auto-checkouts, resets, stashes user work, or bypasses Git hooks by default.",
  },
  {
    title: "Local-first privacy",
    desc: "No telemetry, no accounts, and no credential collection. URLs, tokens, and auth headers are redacted before persistence or copy.",
  },
];

function sanitizeDiagnostic(raw: string): string {
  return raw
    .replace(/(https?:\/\/)[^@\s/]+@/gi, "$1[REDACTED]@")
    .replace(/(authorization:\s*(?:bearer|basic)\s+)\S+/gi, "$1[REDACTED]")
    .replace(/([?&](?:token|access_token|key|password|secret)=)[^&\s]+/gi, "$1[REDACTED]");
}

function safeReadBool(key: string, fallback: boolean): boolean {
  try {
    const val = localStorage.getItem(key);
    if (val === "1") return true;
    if (val === "0") return false;
  } catch {}
  return fallback;
}

function safeWrite(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {}
}

export function SettingsView({
  initialTab = "general",
  repositories: propRepositories,
  onSelectRepo,
  onRepositoriesChanged,
  onReplayOnboarding,
  onNotify,
}: {
  initialTab?: SettingsTab;
  repositories?: Repository[];
  onSelectRepo?: (repoId: number) => void;
  onRepositoriesChanged?: () => void;
  onReplayOnboarding?: () => void;
  onNotify?: (message: string) => void;
}) {
  const {
    theme,
    density,
    motion,
    textScale,
    timeFormat,
    setTheme,
    setDensity,
    setMotion,
    setTextScale,
    setTimeFormat,
    resetAppearanceDefaults,
  } = useAppearance();

  const [activeTab, setActiveTab] = useState<SettingsTab>(initialTab);
  const [navQuery, setNavQuery] = useState("");
  const [repoQuery, setRepoQuery] = useState("");
  const [shortcutQuery, setShortcutQuery] = useState("");

  // Sync tab if parent requests jumping straight to a category (e.g. from ScheduleComposer)
  const [prevInitialTab, setPrevInitialTab] = useState<SettingsTab>(initialTab);
  if (initialTab !== prevInitialTab) {
    setPrevInitialTab(initialTab);
    setActiveTab(initialTab);
  }

  // Inline feedback banner
  const [statusNotice, setStatusNotice] = useState<{
    kind: "info" | "error";
    text: string;
  } | null>(null);
  const noticeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const showNotice = useCallback(
    (text: string, kind: "info" | "error" = "info") => {
      setStatusNotice({ kind, text });
      if (kind === "info" && onNotify) onNotify(text);
      if (noticeTimerRef.current) clearTimeout(noticeTimerRef.current);
      if (kind === "info") {
        noticeTimerRef.current = setTimeout(() => setStatusNotice(null), 4000);
      }
    },
    [onNotify],
  );
  useEffect(
    () => () => {
      if (noticeTimerRef.current) clearTimeout(noticeTimerRef.current);
    },
    [],
  );

  // Repositories
  const [loadedRepos, setLoadedRepos] = useState<Repository[]>(propRepositories ?? []);
  const repos = propRepositories ?? loadedRepos;
  const [repoToRemove, setRepoToRemove] = useState<{
    id: number;
    name: string;
    draftCount: number;
    scheduledCount: number;
  } | null>(null);

  const refreshRepos = useCallback(() => {
    api
      .listRepositories()
      .then((list) => {
        setLoadedRepos(list);
        onRepositoriesChanged?.();
      })
      .catch(() => {});
  }, [onRepositoriesChanged]);

  // Scheduler & Execution settings
  const [executionMode, setExecutionMode] = useState("commit_only");
  const [modeLoading, setModeLoading] = useState(true);
  const [missedPolicy, setMissedPolicy] = useState("run_immediately");
  const [policyLoading, setPolicyLoading] = useState(true);
  const [schedulerPaused, setSchedulerPaused] = useState(false);
  const [scheduledItems, setScheduledItems] = useState<QueueItem[]>([]);
  const [recentEvents, setRecentEvents] = useState<ActivityEvent[]>([]);

  // Git environment
  const [gitCheck, setGitCheck] = useState<GitCheckResult | null>(null);
  const [gitCheckAttempted, setGitCheckAttempted] = useState(false);
  const [checkingGit, setCheckingGit] = useState(false);
  const [lastScanTime, setLastScanTime] = useState<string>("Not scanned yet");

  // Preferences
  const [autostart, setAutostart] = useState(() => safeReadBool("gitoutbox.autostart", false));
  const [startMinimized, setStartMinimized] = useState(() =>
    safeReadBool("gitoutbox.start_minimized", false),
  );
  const [closeToTray, setCloseToTray] = useState(() =>
    safeReadBool("gitoutbox.close_to_tray", true),
  );
  const [minimizeToTray, setMinimizeToTray] = useState(() =>
    safeReadBool("gitoutbox.minimize_to_tray", false),
  );
  const [notifyCommitSuccess, setNotifyCommitSuccess] = useState(() =>
    safeReadBool("gitoutbox.notify_commit", true),
  );
  const [notifyPushSuccess, setNotifyPushSuccess] = useState(() =>
    safeReadBool("gitoutbox.notify_push", true),
  );
  const [notifyFailure, setNotifyFailure] = useState(() =>
    safeReadBool("gitoutbox.notify_failure", true),
  );
  const [notifyMissed, setNotifyMissed] = useState(() =>
    safeReadBool("gitoutbox.notify_missed", true),
  );
  const [notifyUpdate, setNotifyUpdate] = useState(() =>
    safeReadBool("gitoutbox.notify_update", true),
  );

  // Manual update check
  const [lastChecked, setLastChecked] = useState<string | null>(() => {
    try {
      return localStorage.getItem("gitoutbox.last_checked_update");
    } catch {
      return null;
    }
  });
  const [checkingUpdate, setCheckingUpdate] = useState(false);
  const [updateStatus, setUpdateStatus] = useState<"idle" | "up_to_date" | "available" | "error">(
    "idle",
  );
  const [latestVersion, setLatestVersion] = useState<{ tag: string; url: string } | null>(null);
  const [updateError, setUpdateError] = useState<string | null>(null);

  // Diagnostics modal & snapshot storage usage
  const [logsModalOpen, setLogsModalOpen] = useState(false);
  const [diagStatus, setDiagStatus] = useState<string | null>(null);
  const [diagnosticsBundle, setDiagnosticsBundle] = useState<DiagnosticsBundle | null>(null);
  const [exportedLogs, setExportedLogs] = useState("");
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [snapshotUsage, setSnapshotUsage] = useState<SnapshotStorageUsage | null>(null);
  const [snapshotGcBusy, setSnapshotGcBusy] = useState(false);

  const refreshSnapshotUsage = useCallback(() => {
    api
      .getSnapshotStorageUsage()
      .then(setSnapshotUsage)
      .catch(() => {});
  }, []);

  useEffect(() => {
    if (activeTab === "storage") refreshSnapshotUsage();
  }, [activeTab, refreshSnapshotUsage]);

  useEffect(() => {
    if (activeTab !== "diagnostics") return;
    let active = true;
    api
      .getDiagnosticsSummary()
      .then((bundle) => {
        if (active) setDiagnosticsBundle(bundle);
      })
      .catch(() => {
        if (active) setDiagnosticsBundle(null);
      });
    return () => {
      active = false;
    };
  }, [activeTab]);

  const handleCleanSnapshots = async () => {
    setSnapshotGcBusy(true);
    try {
      const res = await api.gcSnapshots();
      setSnapshotUsage(res.storage);
      showNotice(
        `Cleaned ${res.deleted_blobs} unused blob${res.deleted_blobs === 1 ? "" : "s"} (${(res.freed_bytes / (1024 * 1024)).toFixed(2)} MB freed).`,
      );
    } catch (e) {
      showNotice(`Snapshot cleanup failed: ${String(e)}`, "error");
    } finally {
      setSnapshotGcBusy(false);
    }
  };

  const copyText = useCallback(
    (value: string, id: string, label = "Copied to clipboard") => {
      navigator.clipboard?.writeText(value).catch(() => {});
      setCopiedId(id);
      showNotice(label);
      setTimeout(() => setCopiedId((prev) => (prev === id ? null : prev)), 1500);
    },
    [showNotice],
  );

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
      .then(setSchedulerPaused)
      .catch(() => {});

    if (!propRepositories) {
      api
        .listRepositories()
        .then(setLoadedRepos)
        .catch(() => {});
    }

    api
      .listAllScheduledItems()
      .then(setScheduledItems)
      .catch(() => {});

    api
      .listActivityEvents(20)
      .then(setRecentEvents)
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
  }, [propRepositories]);

  const loadGitCheck = useCallback(() => {
    setCheckingGit(true);
    setGitCheckAttempted(true);
    setLastScanTime(formatDateTime(Math.floor(Date.now() / 1000), timeFormat));
    api
      .gitCheck()
      .then(setGitCheck)
      .catch(() => setGitCheck(null))
      .finally(() => setCheckingGit(false));
  }, [timeFormat]);

  useEffect(() => {
    if (
      (activeTab === "git" || activeTab === "diagnostics") &&
      !gitCheck &&
      !checkingGit &&
      !gitCheckAttempted
    ) {
      loadGitCheck();
    }
  }, [activeTab, gitCheck, checkingGit, gitCheckAttempted, loadGitCheck]);

  const handleModeChange = async (mode: string) => {
    const prev = executionMode;
    setExecutionMode(mode);
    try {
      await api.setExecutionMode(mode);
      showNotice(`Delivery mode set to ${formatDeliveryModeLabel(mode)}`);
    } catch (e) {
      setExecutionMode(prev);
      showNotice(`Could not update delivery mode: ${String(e)}`, "error");
    }
  };

  const handlePolicyChange = async (policy: string) => {
    const prev = missedPolicy;
    setMissedPolicy(policy);
    try {
      await api.setMissedSchedulePolicy(policy);
      showNotice("Missed schedule policy updated");
    } catch (e) {
      setMissedPolicy(prev);
      showNotice(`Could not update missed policy: ${String(e)}`, "error");
    }
  };

  const handleToggleSchedulerPaused = async () => {
    const next = !schedulerPaused;
    setSchedulerPaused(next);
    try {
      const confirmed = await api.setSchedulerPaused(next);
      setSchedulerPaused(confirmed);
      showNotice(confirmed ? "Scheduler paused" : "Scheduler resumed");
    } catch (e) {
      setSchedulerPaused(!next);
      showNotice(String(e), "error");
    }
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
        safeWrite("gitoutbox.autostart", value ? "1" : "0");
        break;
      case "start_minimized":
        setStartMinimized(value);
        safeWrite("gitoutbox.start_minimized", value ? "1" : "0");
        break;
      case "close_to_tray":
        setCloseToTray(value);
        safeWrite("gitoutbox.close_to_tray", value ? "1" : "0");
        break;
      case "minimize_to_tray":
        setMinimizeToTray(value);
        safeWrite("gitoutbox.minimize_to_tray", value ? "1" : "0");
        break;
      case "notify_commit":
        setNotifyCommitSuccess(value);
        safeWrite("gitoutbox.notify_commit", value ? "1" : "0");
        break;
      case "notify_push":
        setNotifyPushSuccess(value);
        safeWrite("gitoutbox.notify_push", value ? "1" : "0");
        break;
      case "notify_failure":
        setNotifyFailure(value);
        safeWrite("gitoutbox.notify_failure", value ? "1" : "0");
        break;
      case "notify_missed":
        setNotifyMissed(value);
        safeWrite("gitoutbox.notify_missed", value ? "1" : "0");
        break;
      case "notify_update":
        setNotifyUpdate(value);
        safeWrite("gitoutbox.notify_update", value ? "1" : "0");
        break;
    }

    api.setAppPreferences(nextPrefs).catch((e) => {
      showNotice(`Failed to save preference: ${String(e)}`, "error");
    });
  };

  const handleAddRepo = async () => {
    try {
      const picked = await open({
        directory: true,
        multiple: false,
        title: "Add local repository",
      });
      if (typeof picked !== "string") return;
      const result = await api.addRepository(picked);
      refreshRepos();
      showNotice(
        result.already_exists
          ? `"${result.repository.name}" is already tracked.`
          : `Added "${result.repository.name}".`,
      );
    } catch (e) {
      showNotice(String(e), "error");
    }
  };

  const handleOpenInExplorer = async (path: string) => {
    try {
      await api.openInExplorer(path);
    } catch (e) {
      showNotice(String(e), "error");
    }
  };

  const handleRemoveRepoInit = async (repo: Repository) => {
    try {
      const [draftCount, scheduledCount] = await Promise.all([
        api.countDraftItems(repo.id),
        api.countScheduledItems(repo.id),
      ]);
      setRepoToRemove({ id: repo.id, name: repo.name, draftCount, scheduledCount });
    } catch {
      setRepoToRemove({ id: repo.id, name: repo.name, draftCount: 0, scheduledCount: 0 });
    }
  };

  const handleRemoveRepoConfirm = async () => {
    if (!repoToRemove) return;
    try {
      await api.removeRepository(repoToRemove.id);
      refreshRepos();
      showNotice(`Removed "${repoToRemove.name}" from GitOutbox`);
    } catch (e) {
      showNotice(String(e), "error");
    } finally {
      setRepoToRemove(null);
    }
  };

  const handleOpenAppData = async () => {
    try {
      await api.openAppDataDir();
    } catch (e) {
      showNotice(String(e), "error");
    }
  };

  const handleExportLogs = async () => {
    try {
      const events = await api.listActivityEvents(100);
      const text = events
        .map(
          (e) =>
            `[${new Date(e.ts * 1000).toISOString()}] [${e.level.toUpperCase()}] ${e.event_type}: ${sanitizeDiagnostic(e.message)}`,
        )
        .join("\n");
      setExportedLogs(text || "No activity events recorded.");
      setLogsModalOpen(true);
    } catch (e) {
      showNotice(String(e), "error");
    }
  };

  const handleClearCache = () => {
    try {
      localStorage.removeItem("gitoutbox.last_view");
      localStorage.removeItem("gitoutbox.outbox_view");
    } catch {}
    loadGitCheck();
    showNotice("Transient UI view cache cleared. Repositories and drafts were not changed.");
  };

  const handleCheckUpdate = async () => {
    setCheckingUpdate(true);
    setUpdateError(null);
    try {
      const res = await fetch(
        "https://api.github.com/repos/i-ayushsingh/gitoutbox/releases/latest",
        { headers: { Accept: "application/vnd.github+json" } },
      );
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data: { tag_name?: string; html_url?: string } = await res.json();
      const tag = data.tag_name?.trim() ?? "";
      const url = data.html_url || "https://github.com/i-ayushsingh/gitoutbox/releases/latest";
      const label = formatDateTime(Math.floor(Date.now() / 1000), timeFormat);
      setLastChecked(label);
      safeWrite("gitoutbox.last_checked_update", label);
      if (tag && tag !== "v0.2.2") {
        setUpdateStatus("available");
        setLatestVersion({ tag, url });
      } else {
        setUpdateStatus("up_to_date");
        setLatestVersion(null);
      }
    } catch (err) {
      setUpdateStatus("error");
      setLatestVersion(null);
      setUpdateError(err instanceof Error ? err.message : "Network unavailable");
    } finally {
      setCheckingUpdate(false);
    }
  };

  const filteredTabs = useMemo(() => {
    const q = navQuery.trim().toLowerCase();
    if (!q) return TABS;
    return TABS.filter(
      (t) => t.label.toLowerCase().includes(q) || t.keywords.toLowerCase().includes(q),
    );
  }, [navQuery]);

  const filteredRepos = useMemo(() => {
    const q = repoQuery.trim().toLowerCase();
    if (!q) return repos;
    return repos.filter(
      (r) => r.name.toLowerCase().includes(q) || r.path.toLowerCase().includes(q),
    );
  }, [repos, repoQuery]);

  const filteredShortcuts = useMemo(() => {
    const q = shortcutQuery.trim().toLowerCase();
    if (!q) return KEYBOARD_SHORTCUTS;
    return KEYBOARD_SHORTCUTS.filter(
      (s) =>
        s.label.toLowerCase().includes(q) ||
        s.keys.toLowerCase().includes(q) ||
        s.group.toLowerCase().includes(q),
    );
  }, [shortcutQuery]);

  const pendingCount = useMemo(
    () => scheduledItems.filter((i) => i.status === "Scheduled").length,
    [scheduledItems],
  );
  const pushPendingCount = useMemo(
    () => scheduledItems.filter((i) => isPushPendingStatus(i.status)).length,
    [scheduledItems],
  );
  const attentionCount = useMemo(
    () => scheduledItems.filter((i) => isAttentionStatus(i.status)).length,
    [scheduledItems],
  );
  const nextItem = useMemo(
    () =>
      scheduledItems
        .filter((i) => i.status === "Scheduled" && i.scheduled_time != null)
        .sort((a, b) => (a.scheduled_time ?? 0) - (b.scheduled_time ?? 0))[0] ?? null,
    [scheduledItems],
  );

  const diagnosticSummary = useMemo(() => {
    const lines = [
      "GitOutbox Diagnostics Summary (sanitized)",
      `App version: 0.2.2`,
      ...(diagnosticsBundle?.sandbox_mode ? ["Environment: Test sandbox (isolated app data)"] : []),
      `Platform: ${typeof navigator !== "undefined" ? navigator.platform : "Windows"}`,
      `Theme: ${theme} | Density: ${density} | Text scale: ${textScale}% | Motion: ${motion} | Time format: ${timeFormat}`,
      `Git installed: ${gitCheck ? (gitCheck.installed ? "yes" : "no") : "not checked"}`,
      `Git version: ${gitCheck?.version ?? "unknown"}`,
      `Global git identity configured: ${gitCheck ? (gitCheck.user_name && gitCheck.user_email ? "yes" : "no") : "unknown"}`,
      `Tracked repositories: ${repos.length}`,
      `Scheduler state: ${schedulerPaused ? "paused" : "running"}`,
      `Pending scheduled items: ${pendingCount} | Push pending: ${pushPendingCount} | Needs attention: ${attentionCount}`,
      `Delivery mode default: ${executionMode}`,
      `Missed schedule policy: ${missedPolicy}`,
      `Recent activity events sampled: ${recentEvents.length}`,
    ];
    return sanitizeDiagnostic(lines.join("\n"));
  }, [
    theme,
    density,
    textScale,
    motion,
    timeFormat,
    gitCheck,
    repos.length,
    schedulerPaused,
    pendingCount,
    pushPendingCount,
    attentionCount,
    executionMode,
    missedPolicy,
    recentEvents.length,
    diagnosticsBundle?.sandbox_mode,
  ]);

  return (
    <div className="flex h-full min-h-0 flex-col bg-[var(--color-workspace)] p-[var(--workspace-pad)]">
      {/* Header */}
      <header className="mb-3 flex shrink-0 flex-wrap items-end justify-between gap-3 px-0.5">
        <div>
          <h1 className="text-[24px] leading-8 font-semibold tracking-[-0.02em] text-[var(--color-text)]">
            Settings
          </h1>
          <p className="text-[12px] text-[var(--color-secondary)]">
            Appearance, repository management, Git environment, scheduling defaults, and safety.
          </p>
        </div>

        {/* Compact mobile category picker */}
        <select
          aria-label="Settings category"
          value={activeTab}
          onChange={(e) => setActiveTab(e.target.value as SettingsTab)}
          className="h-9 rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface)] px-2.5 text-[13px] text-[var(--color-text)] outline-none md:hidden"
        >
          {TABS.map((t) => (
            <option key={t.id} value={t.id}>
              {t.label}
            </option>
          ))}
        </select>
      </header>

      {statusNotice && (
        <div
          role={statusNotice.kind === "error" ? "alert" : "status"}
          className={cn(
            "mb-3 flex shrink-0 items-center justify-between gap-2 rounded-[9px] border px-3 py-2 text-[12px]",
            statusNotice.kind === "error"
              ? "border-[color-mix(in_srgb,var(--color-error)_35%,transparent)] bg-[color-mix(in_srgb,var(--color-error)_10%,var(--color-surface))] text-[var(--color-error)]"
              : "border-[var(--color-border)] bg-[var(--color-surface)] text-[var(--color-text)]",
          )}
        >
          <span>{statusNotice.text}</span>
          <IconButton label="Dismiss notice" size="icon-sm" onClick={() => setStatusNotice(null)}>
            <X className="size-3.5" aria-hidden="true" />
          </IconButton>
        </div>
      )}

      {/* Split Desktop Settings Container */}
      <div className="panel-surface flex min-h-0 flex-1 overflow-hidden">
        {/* Searchable Secondary Category Rail */}
        <nav
          aria-label="Settings categories"
          className="hidden w-[224px] shrink-0 flex-col border-r border-[var(--color-border-subtle)] bg-[var(--color-sidebar-secondary)] p-2.5 md:flex"
        >
          <SearchInput
            data-search-input="true"
            value={navQuery}
            onChange={(e) => setNavQuery(e.target.value)}
            onClear={() => setNavQuery("")}
            placeholder="Search settings…"
            aria-label="Search settings"
            className="h-8 bg-[var(--color-panel)] text-[12px]"
          />

          <div className="mt-2.5 min-h-0 flex-1 space-y-0.5 overflow-y-auto">
            {filteredTabs.length === 0 ? (
              <p className="px-2 py-3 text-[12px] text-[var(--color-tertiary)]">
                No matching categories.
              </p>
            ) : (
              filteredTabs.map(({ id, label, icon: Icon }) => {
                const active = activeTab === id;
                return (
                  <button
                    key={id}
                    type="button"
                    aria-current={active ? "page" : undefined}
                    onClick={() => setActiveTab(id)}
                    className={cn(
                      "flex h-8 w-full cursor-pointer items-center gap-2.5 rounded-[var(--radius-control)] border px-2.5 text-left text-[13px] font-medium transition-[background-color,border-color,color,box-shadow,transform] duration-[var(--motion-tab)] active:scale-[0.99]",
                      active
                        ? "nav-active-pill text-[var(--color-text)]"
                        : "border-transparent text-[var(--color-secondary)] hover:bg-[var(--color-hover)] hover:text-[var(--color-text)]",
                    )}
                  >
                    <Icon
                      className={cn(
                        "size-4 shrink-0",
                        active ? "text-[var(--color-accent)]" : "text-[var(--color-tertiary)]",
                      )}
                      aria-hidden="true"
                      strokeWidth={1.75}
                    />
                    <span className="truncate">{label}</span>
                  </button>
                );
              })
            )}
          </div>
        </nav>

        {/* Settings Detail Region */}
        <div className="min-w-0 flex-1 overflow-y-auto p-5 sm:p-6">
          <div key={activeTab} className="mx-auto max-w-[680px] space-y-6 pb-8 animate-tabEnter">
            {activeTab === "general" && (
              <>
                <SettingsHeader
                  title="General"
                  desc="Desktop startup, system tray behavior, and first-run setup."
                />
                <SettingsSection title="Startup & Window Behavior">
                  <SettingsRow
                    title="Launch with Windows"
                    desc="Start GitOutbox automatically when you sign in to Windows."
                  >
                    <Switch
                      aria-label="Launch with Windows"
                      checked={autostart}
                      onCheckedChange={(v) => updateAppPreference("autostart", v)}
                    />
                  </SettingsRow>
                  <SettingsRow
                    title="Start minimized"
                    desc="Launch directly into the system tray without opening the main window."
                  >
                    <Switch
                      aria-label="Start minimized"
                      checked={startMinimized}
                      onCheckedChange={(v) => updateAppPreference("start_minimized", v)}
                    />
                  </SettingsRow>
                  <SettingsRow
                    title="Close to system tray"
                    desc="Keep GitOutbox running in the tray when the window is closed so scheduled deliveries continue."
                  >
                    <Switch
                      aria-label="Close to system tray"
                      checked={closeToTray}
                      onCheckedChange={(v) => updateAppPreference("close_to_tray", v)}
                    />
                  </SettingsRow>
                  <SettingsRow
                    title="Minimize to system tray"
                    desc="Hide the taskbar button when minimizing the window."
                  >
                    <Switch
                      aria-label="Minimize to system tray"
                      checked={minimizeToTray}
                      onCheckedChange={(v) => updateAppPreference("minimize_to_tray", v)}
                    />
                  </SettingsRow>
                </SettingsSection>

                {onReplayOnboarding && (
                  <SettingsSection title="Setup guide">
                    <SettingsRow
                      title="Open welcome & setup guide"
                      desc="Revisit the optional theme picker, Git environment check, and repository step."
                    >
                      <Button variant="outline" size="sm" onClick={onReplayOnboarding}>
                        <Sparkles
                          className="size-3.5 text-[var(--color-accent)]"
                          aria-hidden="true"
                        />
                        Open setup guide
                      </Button>
                    </SettingsRow>
                  </SettingsSection>
                )}
              </>
            )}

            {activeTab === "appearance" && (
              <>
                <SettingsHeader
                  title="Appearance"
                  desc="Choose your workspace theme, density, typography scale, motion, and clock format."
                />

                <SettingsSection title="Theme">
                  <div className="grid grid-cols-1 gap-2.5 p-1 sm:grid-cols-2">
                    {THEME_OPTIONS.map((opt) => {
                      const selected = theme === opt.value;
                      return (
                        <button
                          key={opt.value}
                          type="button"
                          aria-pressed={selected}
                          onClick={() => setTheme(opt.value)}
                          className={cn(
                            "flex cursor-pointer flex-col gap-2.5 rounded-[10px] border p-3 text-left transition-colors",
                            selected
                              ? "border-[var(--color-brand)] bg-[var(--color-selected)] shadow-[var(--surface-highlight)]"
                              : "border-[var(--color-border)] bg-[var(--color-workspace)] hover:bg-[var(--color-hover)]",
                          )}
                        >
                          {/* Mini workspace preview card */}
                          <div
                            aria-hidden="true"
                            className="flex h-14 w-full overflow-hidden rounded-[6px] border"
                            style={{
                              backgroundColor: opt.preview.bg,
                              borderColor: opt.preview.line,
                            }}
                          >
                            <div
                              className="flex w-10 flex-col gap-1.5 border-r p-1.5"
                              style={{
                                backgroundColor: opt.preview.rail,
                                borderColor: opt.preview.line,
                              }}
                            >
                              <span
                                className="h-2 w-full rounded-sm"
                                style={{ backgroundColor: opt.preview.accent }}
                              />
                              <span
                                className="h-1.5 w-4/5 rounded-sm opacity-45"
                                style={{ backgroundColor: opt.preview.line }}
                              />
                              <span
                                className="h-1.5 w-3/5 rounded-sm opacity-45"
                                style={{ backgroundColor: opt.preview.line }}
                              />
                            </div>
                            <div className="flex flex-1 flex-col gap-1.5 p-2">
                              <div
                                className="h-3 w-2/3 rounded-sm"
                                style={{ backgroundColor: opt.preview.panel }}
                              />
                              <div
                                className="flex-1 rounded-sm border"
                                style={{
                                  backgroundColor: opt.preview.panel,
                                  borderColor: opt.preview.line,
                                }}
                              />
                            </div>
                          </div>

                          <div className="flex items-start justify-between gap-2">
                            <div>
                              <div className="text-[13px] font-semibold text-[var(--color-text)]">
                                {opt.label}
                              </div>
                              <div className="mt-0.5 text-[11px] leading-4 text-[var(--color-secondary)]">
                                {opt.desc}
                              </div>
                            </div>
                            {selected && (
                              <span className="inline-flex size-5 shrink-0 items-center justify-center rounded-full bg-[var(--color-brand)] text-white">
                                <Check className="size-3" aria-hidden="true" />
                              </span>
                            )}
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </SettingsSection>

                <SettingsSection title="Layout & Typography">
                  <div className="grid grid-cols-1 gap-2 p-1 sm:grid-cols-2">
                    {DENSITY_OPTIONS.map((opt) => {
                      const selected = density === opt.value;
                      return (
                        <button
                          key={opt.value}
                          type="button"
                          aria-pressed={selected}
                          onClick={() => setDensity(opt.value)}
                          className={cn(
                            "cursor-pointer rounded-[9px] border px-3 py-2.5 text-left transition-colors",
                            selected
                              ? "border-[var(--color-brand)] bg-[var(--color-selected)]"
                              : "border-[var(--color-border)] bg-[var(--color-workspace)] hover:bg-[var(--color-hover)]",
                          )}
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

                  <SettingsRow
                    title="Text scale"
                    desc="Scales interface typography relative to the default 100% size."
                  >
                    <SegmentedGroup
                      label="Text scale"
                      options={TEXT_SCALE_OPTIONS}
                      value={textScale}
                      onChange={setTextScale}
                      tabular
                    />
                  </SettingsRow>

                  <SettingsRow
                    title="Motion preference"
                    desc="System follows your Windows reduced-motion setting."
                  >
                    <SegmentedGroup
                      label="Motion preference"
                      options={MOTION_OPTIONS}
                      value={motion}
                      onChange={setMotion}
                    />
                  </SettingsRow>

                  <SettingsRow
                    title="Time format"
                    desc="Applies consistently across Outbox, Calendar, Inspector, Drafts, Activity, and Status bar."
                  >
                    <SegmentedGroup
                      label="Time format"
                      options={TIME_FORMAT_OPTIONS}
                      value={timeFormat}
                      onChange={setTimeFormat}
                    />
                  </SettingsRow>
                </SettingsSection>

                <SettingsSection title="Reset appearance">
                  <SettingsRow
                    title="Restore default appearance"
                    desc="Resets only theme, density, text scale, motion, and time format. Repositories, drafts, and schedules are untouched."
                  >
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => {
                        resetAppearanceDefaults();
                        showNotice("Appearance defaults restored");
                      }}
                    >
                      <RotateCcw className="size-3.5" aria-hidden="true" />
                      Restore defaults
                    </Button>
                  </SettingsRow>
                </SettingsSection>
              </>
            )}

            {activeTab === "repositories" && (
              <>
                <SettingsHeader
                  title="Repositories"
                  desc="Manage local repositories registered with GitOutbox."
                  action={
                    <Button variant="primary" size="sm" onClick={handleAddRepo}>
                      <Plus className="size-3.5" aria-hidden="true" />
                      Add repository
                    </Button>
                  }
                />

                <div className="relative">
                  <Search
                    className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-[var(--color-tertiary)]"
                    aria-hidden="true"
                  />
                  <Input
                    value={repoQuery}
                    onChange={(e) => setRepoQuery(e.target.value)}
                    placeholder="Filter tracked repositories…"
                    aria-label="Filter tracked repositories"
                    className="h-9 pl-8 text-[13px]"
                  />
                </div>

                {filteredRepos.length === 0 ? (
                  <div className="rounded-[var(--radius-panel)] border border-[var(--color-border-subtle)] bg-[var(--color-surface)] p-6 text-center text-[13px] text-[var(--color-secondary)]">
                    {repos.length === 0
                      ? "No repositories added yet. Add a local Git repository to get started."
                      : "No repositories match your filter."}
                  </div>
                ) : (
                  <div className="divide-y divide-[var(--color-border-subtle)] rounded-[var(--radius-panel)] border border-[var(--color-border)] bg-[var(--color-surface)]">
                    {filteredRepos.map((repo) => (
                      <div
                        key={repo.id}
                        className="flex flex-wrap items-center justify-between gap-3 px-4 py-3"
                      >
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-2">
                            <FolderGit2
                              className="size-4 shrink-0 text-[var(--color-tertiary)]"
                              aria-hidden="true"
                            />
                            <span className="truncate text-[13px] font-semibold text-[var(--color-text)]">
                              {repo.name}
                            </span>
                          </div>
                          <div
                            className="mt-0.5 truncate font-[family-name:var(--font-mono)] text-[11px] text-[var(--color-tertiary)]"
                            title={repo.path}
                          >
                            {repo.path}
                          </div>
                        </div>

                        <div className="flex shrink-0 items-center gap-1">
                          {onSelectRepo && (
                            <Button
                              variant="outline"
                              size="sm"
                              className="h-7 px-2.5 text-[12px]"
                              onClick={() => onSelectRepo(repo.id)}
                            >
                              Open
                            </Button>
                          )}
                          <IconButton
                            label={`Reveal ${repo.name} in Explorer`}
                            size="icon-sm"
                            onClick={() => handleOpenInExplorer(repo.path)}
                          >
                            <FolderOpen className="size-3.5" aria-hidden="true" />
                          </IconButton>
                          <IconButton
                            label={`Copy path for ${repo.name}`}
                            size="icon-sm"
                            onClick={() => copyText(repo.path, `repo-${repo.id}`, "Path copied")}
                          >
                            {copiedId === `repo-${repo.id}` ? (
                              <Check
                                className="size-3.5 text-[var(--color-success)]"
                                aria-hidden="true"
                              />
                            ) : (
                              <Copy className="size-3.5" aria-hidden="true" />
                            )}
                          </IconButton>
                          <IconButton
                            label={`Refresh repository list`}
                            size="icon-sm"
                            onClick={() => {
                              refreshRepos();
                              showNotice(`Refreshed "${repo.name}"`);
                            }}
                          >
                            <RefreshCw className="size-3.5" aria-hidden="true" />
                          </IconButton>
                          <IconButton
                            label={`Remove ${repo.name}`}
                            size="icon-sm"
                            className="hover:text-[var(--color-error)]"
                            onClick={() => handleRemoveRepoInit(repo)}
                          >
                            <Trash2 className="size-3.5" aria-hidden="true" />
                          </IconButton>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </>
            )}

            {activeTab === "git" && (
              <>
                <SettingsHeader
                  title="Git"
                  desc="Local Git CLI verification and global commit author configuration."
                  action={
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={loadGitCheck}
                      disabled={checkingGit}
                    >
                      <RefreshCw
                        className={cn("size-3.5", checkingGit && "animate-spin")}
                        aria-hidden="true"
                      />
                      Recheck Git
                    </Button>
                  }
                />

                <SettingsSection title="Local environment">
                  {checkingGit ? (
                    <div className="flex items-center gap-2 px-3 py-4 text-[13px] text-[var(--color-secondary)]">
                      <Loader2 className="size-4 animate-spin text-[var(--color-accent)]" />
                      Checking Git installation…
                    </div>
                  ) : gitCheck ? (
                    <>
                      <SettingsRow title="Git CLI" desc="Required for inspection and commits">
                        <Badge variant={gitCheck.installed ? "success" : "error"}>
                          {gitCheck.installed ? "Verified" : "Unavailable"}
                        </Badge>
                      </SettingsRow>
                      <SettingsRow title="Executable path" desc="Detected binary path">
                        <Mono className="max-w-[260px] truncate text-[12px] text-[var(--color-text)]">
                          {gitCheck.git_path ?? "git"}
                        </Mono>
                      </SettingsRow>
                      <SettingsRow title="Version" desc="Installed Git CLI release">
                        <Mono className="text-[12px] text-[var(--color-text)]">
                          {gitCheck.version ?? "Unknown"}
                        </Mono>
                      </SettingsRow>
                      <SettingsRow
                        title="Global author identity"
                        desc="Used when a repository does not define local user.name / user.email"
                      >
                        <Badge
                          variant={
                            gitCheck.user_name && gitCheck.user_email ? "success" : "warning"
                          }
                        >
                          {gitCheck.user_name && gitCheck.user_email ? "Configured" : "Missing"}
                        </Badge>
                      </SettingsRow>
                      <SettingsRow title="user.name">
                        <Mono className="text-[12px] text-[var(--color-text)]">
                          {gitCheck.user_name ?? "Not set"}
                        </Mono>
                      </SettingsRow>
                      <SettingsRow title="user.email">
                        <Mono className="text-[12px] text-[var(--color-text)]">
                          {gitCheck.user_email ?? "Not set"}
                        </Mono>
                      </SettingsRow>
                      <SettingsRow title="init.defaultBranch">
                        <Mono className="text-[12px] text-[var(--color-text)]">
                          {gitCheck.default_branch ?? "main"}
                        </Mono>
                      </SettingsRow>
                      <SettingsRow title="Last checked">
                        <span className="text-[12px] text-[var(--color-secondary)]">
                          {lastScanTime}
                        </span>
                      </SettingsRow>
                    </>
                  ) : (
                    <div className="px-3 py-4 text-[13px] text-[var(--color-error)]">
                      Unable to inspect the local Git environment. Click Recheck Git to try again.
                    </div>
                  )}
                </SettingsSection>
              </>
            )}

            {activeTab === "scheduling" && (
              <>
                <SettingsHeader
                  title="Scheduling"
                  desc="App-wide delivery defaults, missed-schedule handling, and background scheduler controls."
                />

                <SettingsSection title="Default delivery mode (applies app-wide)">
                  <p className="px-1 pb-2 text-[12px] leading-relaxed text-[var(--color-secondary)]">
                    New scheduled deliveries inherit this global default. Changing it does not alter
                    already-completed commits.
                  </p>
                  <div className="divide-y divide-[var(--color-border-subtle)]">
                    {EXECUTION_MODES.map((opt) => (
                      <label
                        key={opt.value}
                        className="flex cursor-pointer items-start justify-between gap-4 rounded-[8px] px-2 py-2.5 hover:bg-[var(--color-hover)]"
                      >
                        <div>
                          <div className="text-[13px] font-medium text-[var(--color-text)]">
                            {opt.label}
                          </div>
                          <div className="mt-0.5 text-[11px] leading-relaxed text-[var(--color-secondary)]">
                            {opt.desc}
                          </div>
                        </div>
                        <input
                          type="radio"
                          name="execution_mode"
                          value={opt.value}
                          checked={executionMode === opt.value}
                          onChange={() => handleModeChange(opt.value)}
                          disabled={modeLoading}
                          className="mt-1 accent-[var(--color-brand)] cursor-pointer"
                        />
                      </label>
                    ))}
                  </div>
                </SettingsSection>

                <SettingsSection title="Missed schedule policy (applies app-wide)">
                  <div className="divide-y divide-[var(--color-border-subtle)]">
                    {MISSED_POLICIES.map((opt) => (
                      <label
                        key={opt.value}
                        className="flex cursor-pointer items-start justify-between gap-4 rounded-[8px] px-2 py-2.5 hover:bg-[var(--color-hover)]"
                      >
                        <div>
                          <div className="text-[13px] font-medium text-[var(--color-text)]">
                            {opt.label}
                          </div>
                          <div className="mt-0.5 text-[11px] leading-relaxed text-[var(--color-secondary)]">
                            {opt.desc}
                          </div>
                        </div>
                        <input
                          type="radio"
                          name="missed_policy"
                          value={opt.value}
                          checked={missedPolicy === opt.value}
                          onChange={() => handlePolicyChange(opt.value)}
                          disabled={policyLoading}
                          className="mt-1 accent-[var(--color-brand)] cursor-pointer"
                        />
                      </label>
                    ))}
                  </div>
                </SettingsSection>

                <SettingsSection title="Background scheduler">
                  <SettingsRow
                    title="Scheduler status"
                    desc="Controls whether due deliveries run automatically while GitOutbox is open."
                  >
                    <div className="flex items-center gap-2">
                      <Badge variant={schedulerPaused ? "warning" : "success"}>
                        {schedulerPaused ? "Paused" : "Running"}
                      </Badge>
                      <Button variant="outline" size="sm" onClick={handleToggleSchedulerPaused}>
                        {schedulerPaused ? (
                          <>
                            <Play className="size-3.5" aria-hidden="true" />
                            Resume
                          </>
                        ) : (
                          <>
                            <Pause className="size-3.5" aria-hidden="true" />
                            Pause
                          </>
                        )}
                      </Button>
                    </div>
                  </SettingsRow>
                  <SettingsRow title="Queued summary">
                    <span className="text-[12px] text-[var(--color-text)] tabular-nums">
                      {pendingCount} scheduled
                      {pushPendingCount > 0 ? ` · ${pushPendingCount} push pending` : ""} ·{" "}
                      {attentionCount} {attentionCount === 1 ? "needs" : "need"} attention
                    </span>
                  </SettingsRow>
                  <SettingsRow title="Next planned delivery">
                    <Mono className="text-[12px] text-[var(--color-text)]">
                      {nextItem?.scheduled_time
                        ? formatDateTime(nextItem.scheduled_time, timeFormat)
                        : "None queued"}
                    </Mono>
                  </SettingsRow>
                  <SettingsRow
                    title="Push retry policy"
                    desc="Applied automatically on transient push failures before pausing in Push pending."
                  >
                    <Mono className="text-[12px] text-[var(--color-secondary)]">
                      3 retries (30s → 120s)
                    </Mono>
                  </SettingsRow>
                </SettingsSection>
              </>
            )}

            {activeTab === "notifications" && (
              <>
                <SettingsHeader
                  title="Notifications"
                  desc="Choose which desktop toast notifications GitOutbox displays."
                />
                <SettingsSection title="Delivery events">
                  <SettingsRow
                    title="Commit completed"
                    desc="Notify when a scheduled local commit succeeds."
                  >
                    <Switch
                      aria-label="Notify on commit completed"
                      checked={notifyCommitSuccess}
                      onCheckedChange={(v) => updateAppPreference("notify_commit", v)}
                    />
                  </SettingsRow>
                  <SettingsRow
                    title="Push completed"
                    desc="Notify when commits are pushed to your remote."
                  >
                    <Switch
                      aria-label="Notify on push completed"
                      checked={notifyPushSuccess}
                      onCheckedChange={(v) => updateAppPreference("notify_push", v)}
                    />
                  </SettingsRow>
                  <SettingsRow
                    title="Execution paused or failed"
                    desc="Notify immediately when safety checks, staging, commit, or push stop."
                  >
                    <Switch
                      aria-label="Notify on execution paused or failed"
                      checked={notifyFailure}
                      onCheckedChange={(v) => updateAppPreference("notify_failure", v)}
                    />
                  </SettingsRow>
                  <SettingsRow
                    title="Missed schedules"
                    desc="Notify when scheduled items were missed while the app was closed or asleep."
                  >
                    <Switch
                      aria-label="Notify on missed schedules"
                      checked={notifyMissed}
                      onCheckedChange={(v) => updateAppPreference("notify_missed", v)}
                    />
                  </SettingsRow>
                  <SettingsRow
                    title="Release updates"
                    desc="Notify when a manual check finds a newer GitOutbox release."
                  >
                    <Switch
                      aria-label="Notify on release updates"
                      checked={notifyUpdate}
                      onCheckedChange={(v) => updateAppPreference("notify_update", v)}
                    />
                  </SettingsRow>
                </SettingsSection>
              </>
            )}

            {activeTab === "safety" && (
              <>
                <SettingsHeader
                  title="Safety"
                  desc="Always-on protections enforced by the Rust backend and core Git engine. These cannot be turned off."
                />
                <SettingsSection title="Mandatory safety invariants">
                  {SAFETY_INVARIANTS.map((inv) => (
                    <div key={inv.title} className="flex items-start gap-3 px-2 py-2.5">
                      <ShieldCheck
                        className="mt-0.5 size-4 shrink-0 text-[var(--color-success)]"
                        aria-hidden="true"
                      />
                      <div>
                        <div className="text-[13px] font-medium text-[var(--color-text)]">
                          {inv.title}
                        </div>
                        <p className="mt-0.5 text-[12px] leading-relaxed text-[var(--color-secondary)]">
                          {inv.desc}
                        </p>
                      </div>
                    </div>
                  ))}
                </SettingsSection>
                <p className="text-[12px] text-[var(--color-tertiary)]">
                  Status vocabulary used across GitOutbox:{" "}
                  {["Scheduled", "PushPending", "Paused", "Failed", "Completed"]
                    .map(formatStatusLabel)
                    .join(" · ")}
                  .
                </p>
              </>
            )}

            {activeTab === "shortcuts" && (
              <>
                <SettingsHeader
                  title="Keyboard shortcuts"
                  desc="Shared desktop shortcuts. Custom shortcut remapping is not yet available."
                />
                <div className="relative">
                  <Search
                    className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-[var(--color-tertiary)]"
                    aria-hidden="true"
                  />
                  <Input
                    value={shortcutQuery}
                    onChange={(e) => setShortcutQuery(e.target.value)}
                    placeholder="Filter shortcuts…"
                    aria-label="Filter keyboard shortcuts"
                    className="h-9 pl-8 text-[13px]"
                  />
                </div>
                <SettingsSection title="Available shortcuts">
                  {filteredShortcuts.length === 0 ? (
                    <p className="px-2 py-3 text-[12px] text-[var(--color-tertiary)]">
                      No matching shortcuts.
                    </p>
                  ) : (
                    filteredShortcuts.map((s) => (
                      <div key={s.id} className="flex items-center justify-between px-2 py-2.5">
                        <div>
                          <div className="text-[13px] font-medium text-[var(--color-text)]">
                            {s.label}
                          </div>
                          <div className="text-[11px] text-[var(--color-tertiary)]">{s.group}</div>
                        </div>
                        <KeyboardShortcut keys={s.keys} />
                      </div>
                    ))
                  )}
                </SettingsSection>
              </>
            )}

            {activeTab === "storage" && (
              <>
                <SettingsHeader
                  title="Data & storage"
                  desc="Where GitOutbox stores your local SQLite database and interface preferences."
                />
                <SettingsSection title="Local data directory">
                  <SettingsRow
                    title="Application data folder"
                    desc="Contains the local SQLite database and diagnostic files under %APPDATA%\\app.gitoutbox.desktop."
                  >
                    <Button variant="outline" size="sm" onClick={handleOpenAppData}>
                      <FolderOpen className="size-3.5" aria-hidden="true" />
                      Open folder
                    </Button>
                  </SettingsRow>
                  <SettingsRow
                    title="Clear transient view cache"
                    desc="Resets remembered tab/view layout only. Repositories, drafts, templates, and schedules are preserved."
                  >
                    <Button variant="outline" size="sm" onClick={handleClearCache}>
                      <RotateCcw className="size-3.5" aria-hidden="true" />
                      Clear view cache
                    </Button>
                  </SettingsRow>
                </SettingsSection>

                <SettingsSection title="Immutable snapshot storage">
                  <SettingsRow
                    title="Local content-addressed blobs"
                    desc={
                      snapshotUsage
                        ? `${snapshotUsage.unique_blob_count} unique · ${snapshotUsage.referenced_blob_count} referenced · ${snapshotUsage.orphan_blob_count} unreferenced (7-day grace period)`
                        : "Deduplicated SHA-256 snapshot blobs stored outside your repositories."
                    }
                  >
                    <div className="flex items-center gap-2">
                      {snapshotUsage && (
                        <Badge
                          variant={
                            snapshotUsage.limit_reached
                              ? "error"
                              : snapshotUsage.warning_reached
                                ? "warning"
                                : "neutral"
                          }
                        >
                          {(snapshotUsage.total_bytes / (1024 * 1024)).toFixed(2)} MB / 1 GB
                        </Badge>
                      )}
                      <Button
                        variant="outline"
                        size="sm"
                        disabled={snapshotGcBusy}
                        onClick={handleCleanSnapshots}
                      >
                        <Trash2 className="size-3.5" aria-hidden="true" />
                        {snapshotGcBusy ? "Cleaning…" : "Clean unused"}
                      </Button>
                    </div>
                  </SettingsRow>
                </SettingsSection>
              </>
            )}

            {activeTab === "diagnostics" && (
              <>
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <SettingsHeader
                    title="Diagnostics"
                    desc="Copy a sanitized environment summary or inspect recent activity logs for troubleshooting."
                  />
                  {diagnosticsBundle?.sandbox_mode && (
                    <Badge variant="warning" data-testid="sandbox-mode-badge">
                      Test sandbox
                    </Badge>
                  )}
                </div>
                {diagnosticsBundle?.sandbox_mode && (
                  <p
                    role="status"
                    className="rounded-[8px] border border-[var(--color-border-subtle)] bg-[var(--color-surface)] px-3 py-2 text-[12px] text-[var(--color-secondary)]"
                  >
                    Running in an isolated test sandbox. Database, logs, snapshots, and WebView data
                    are redirected away from production GitOutbox storage.
                  </p>
                )}
                <SettingsSection title="Sanitized environment summary">
                  <pre className="max-h-96 overflow-auto whitespace-pre-wrap break-words rounded-[8px] border border-[var(--color-border-subtle)] bg-[var(--color-workspace)] p-3 font-[family-name:var(--font-mono)] text-[11px] leading-relaxed text-[var(--color-secondary)]">
                    {diagnosticSummary}
                  </pre>
                  {diagStatus && (
                    <p
                      role="status"
                      className="pt-2 text-[11px] text-[var(--color-secondary)] break-all"
                    >
                      {diagStatus}
                    </p>
                  )}
                  <div className="flex flex-wrap justify-end gap-2 pt-2">
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => {
                        void api
                          .openLogDirectory()
                          .then(() => setDiagStatus("Opened local log directory."))
                          .catch((e) => setDiagStatus(`Could not open logs: ${String(e)}`));
                      }}
                    >
                      Open log directory
                    </Button>
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => {
                        void api
                          .exportDiagnosticsBundle()
                          .then((path) =>
                            setDiagStatus(`Exported sanitized diagnostics to ${path}`),
                          )
                          .catch((e) => setDiagStatus(`Export failed: ${String(e)}`));
                      }}
                    >
                      Export diagnostics
                    </Button>
                    <Button variant="outline" size="sm" onClick={handleExportLogs}>
                      <Terminal className="size-3.5" aria-hidden="true" />
                      View recent logs
                    </Button>
                    <Button
                      variant="primary"
                      size="sm"
                      onClick={() =>
                        copyText(diagnosticSummary, "diag", "Diagnostics summary copied")
                      }
                    >
                      {copiedId === "diag" ? (
                        <Check className="size-3.5" aria-hidden="true" />
                      ) : (
                        <Copy className="size-3.5" aria-hidden="true" />
                      )}
                      Copy summary
                    </Button>
                  </div>
                </SettingsSection>
              </>
            )}

            {activeTab === "about" && (
              <>
                <SettingsHeader
                  title="About GitOutbox"
                  desc="Local-first, open-source Git workflow and delivery manager."
                />
                <div className="rounded-[var(--radius-panel)] border border-[var(--color-border)] bg-[var(--color-surface)] p-5">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div>
                      <div className="text-[16px] font-semibold text-[var(--color-text)]">
                        GitOutbox Desktop
                      </div>
                      <div className="mt-0.5 text-[12px] text-[var(--color-secondary)]">
                        Version <Mono className="text-[var(--color-text)]">0.2.2</Mono> · MIT
                        License · Windows
                      </div>
                    </div>
                    <Badge variant="neutral">Local-first</Badge>
                  </div>
                  <p className="mt-3 text-[13px] leading-relaxed text-[var(--color-secondary)]">
                    Review changes, build commits, and schedule delivery from one local workspace
                    using your existing Git CLI and credentials. Zero telemetry.
                  </p>
                </div>

                <SettingsSection title="Release check (manual)">
                  <SettingsRow
                    title="Current version"
                    desc={
                      lastChecked
                        ? `Last checked ${lastChecked}`
                        : "Checks GitHub Releases only when you click Check now."
                    }
                  >
                    <div className="flex items-center gap-2">
                      {updateStatus === "up_to_date" && <Badge variant="success">Up to date</Badge>}
                      {updateStatus === "available" && latestVersion && (
                        <a
                          href={latestVersion.url}
                          target="_blank"
                          rel="noopener noreferrer"
                          onClick={(e) => {
                            e.preventDefault();
                            void api.openExternalUrl(latestVersion.url).catch(() => {});
                          }}
                          className="inline-flex items-center gap-1 text-[12px] font-medium text-[var(--color-accent)] hover:underline"
                        >
                          {latestVersion.tag} available
                          <ExternalLink className="size-3" aria-hidden="true" />
                        </a>
                      )}
                      {updateStatus === "error" && (
                        <Badge variant="warning">{updateError ?? "Check failed"}</Badge>
                      )}
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={handleCheckUpdate}
                        disabled={checkingUpdate}
                      >
                        <RefreshCw
                          className={cn("size-3.5", checkingUpdate && "animate-spin")}
                          aria-hidden="true"
                        />
                        {checkingUpdate ? "Checking…" : "Check now"}
                      </Button>
                    </div>
                  </SettingsRow>
                </SettingsSection>

                <SettingsSection title="Project links">
                  {[
                    {
                      title: "GitHub Repository",
                      desc: "Source code and documentation",
                      href: "https://github.com/i-ayushsingh/gitoutbox",
                    },
                    {
                      title: "Changelog",
                      desc: "Release history",
                      href: "https://github.com/i-ayushsingh/gitoutbox/blob/main/CHANGELOG.md",
                    },
                    {
                      title: "Report an Issue",
                      desc: "Bug reports and feature feedback",
                      href: "https://github.com/i-ayushsingh/gitoutbox/issues",
                    },
                    {
                      title: "Windows SmartScreen Guide",
                      desc: "Guidance for unsigned desktop builds",
                      href: "https://github.com/i-ayushsingh/gitoutbox/blob/main/docs/SMARTSCREEN_GUIDE.md",
                    },
                    {
                      title: "MIT License",
                      desc: "Open source license terms",
                      href: "https://github.com/i-ayushsingh/gitoutbox/blob/main/LICENSE",
                    },
                  ].map((link) => (
                    <SettingsRow key={link.href} title={link.title} desc={link.desc}>
                      <a
                        href={link.href}
                        target="_blank"
                        rel="noopener noreferrer"
                        onClick={(e) => {
                          e.preventDefault();
                          void api.openExternalUrl(link.href).catch(() => {});
                        }}
                        className="inline-flex items-center gap-1 text-[12px] font-medium text-[var(--color-accent)] hover:underline"
                      >
                        Open
                        <ExternalLink className="size-3" aria-hidden="true" />
                      </a>
                    </SettingsRow>
                  ))}
                </SettingsSection>
              </>
            )}
          </div>
        </div>
      </div>

      {/* Sanitized Activity Log Export Dialog */}
      <Dialog open={logsModalOpen} onOpenChange={setLogsModalOpen}>
        <DialogContent className="max-w-2xl">
          <DialogHeader>
            <DialogTitle>Recent Activity Logs (sanitized)</DialogTitle>
            <DialogDescription>
              Up to the 100 latest local activity events with URL credentials and auth headers
              redacted.
            </DialogDescription>
          </DialogHeader>
          <textarea
            readOnly
            value={exportedLogs}
            rows={14}
            aria-label="Sanitized activity logs"
            className="w-full rounded-[8px] border border-[var(--color-border)] bg-[var(--color-workspace)] p-3 font-[family-name:var(--font-mono)] text-[11px] text-[var(--color-text)] focus:outline-none"
          />
          <DialogFooter>
            <Button variant="ghost" onClick={() => setLogsModalOpen(false)}>
              Close
            </Button>
            <Button
              variant="primary"
              onClick={() => copyText(exportedLogs, "logs", "Logs copied to clipboard")}
            >
              Copy logs
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Repository Removal Confirmation */}
      <AlertDialog
        open={repoToRemove != null}
        onOpenChange={(openState) => {
          if (!openState) setRepoToRemove(null);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Remove {repoToRemove?.name}?</AlertDialogTitle>
            <AlertDialogDescription>
              {repoToRemove && (repoToRemove.draftCount > 0 || repoToRemove.scheduledCount > 0)
                ? `This removes the repository entry plus ${repoToRemove.draftCount} draft${repoToRemove.draftCount === 1 ? "" : "s"} and ${repoToRemove.scheduledCount} scheduled item${repoToRemove.scheduledCount === 1 ? "" : "s"} from GitOutbox. Your local repository folder, working-tree files, and Git history will NOT be deleted or modified.`
                : "Your local repository folder, working-tree files, and Git history will NOT be deleted or modified. Only the GitOutbox entry is removed."}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction variant="destructive" onClick={handleRemoveRepoConfirm}>
              Remove from GitOutbox
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

function SettingsHeader({
  title,
  desc,
  action,
}: {
  title: string;
  desc: string;
  action?: React.ReactNode;
}) {
  return (
    <div className="flex flex-wrap items-start justify-between gap-3 border-b border-[var(--color-border-subtle)] pb-3">
      <div>
        <h2 className="text-[18px] leading-6 font-semibold tracking-[-0.015em] text-[var(--color-text)]">
          {title}
        </h2>
        <p className="mt-1 text-[13px] text-[var(--color-secondary)]">{desc}</p>
      </div>
      {action}
    </div>
  );
}

function SettingsSection({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="space-y-2">
      <h3 className="text-[11px] font-medium uppercase tracking-[0.06em] text-[var(--color-tertiary)]">
        {title}
      </h3>
      <div className="divide-y divide-[var(--color-border-subtle)] rounded-[var(--radius-panel)] border border-[var(--color-border)] bg-[var(--color-surface)] px-3 py-1.5">
        {children}
      </div>
    </section>
  );
}

function SettingsRow({
  title,
  desc,
  children,
}: {
  title: string;
  desc?: string;
  children: React.ReactNode;
}) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 py-2.5">
      <div className="min-w-0 flex-1 pr-2">
        <div className="text-[13px] font-medium text-[var(--color-text)]">{title}</div>
        {desc && (
          <div className="mt-0.5 text-[12px] leading-snug text-[var(--color-secondary)]">
            {desc}
          </div>
        )}
      </div>
      <div className="shrink-0">{children}</div>
    </div>
  );
}

function SegmentedGroup<T extends string>({
  label,
  options,
  value,
  onChange,
  tabular = false,
}: {
  label: string;
  options: { value: T; label: string }[];
  value: T;
  onChange: (next: T) => void;
  tabular?: boolean;
}) {
  return (
    <fieldset
      className={cn(
        "inline-flex rounded-[8px] border border-[var(--color-border)] bg-[var(--color-workspace)] p-0.5",
        tabular && "tabular-nums",
      )}
    >
      <legend className="sr-only">{label}</legend>
      {options.map((opt) => (
        <button
          key={opt.value}
          type="button"
          aria-pressed={value === opt.value}
          onClick={() => onChange(opt.value)}
          className={cn(
            "cursor-pointer rounded-[6px] px-2.5 py-1 text-[12px] font-medium transition-colors",
            value === opt.value
              ? "bg-[var(--color-control)] text-[var(--color-text)] shadow-[var(--surface-highlight)]"
              : "text-[var(--color-secondary)] hover:text-[var(--color-text)]",
          )}
        >
          {opt.label}
        </button>
      ))}
    </fieldset>
  );
}
