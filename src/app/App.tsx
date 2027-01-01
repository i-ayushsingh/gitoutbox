import { open } from "@tauri-apps/plugin-dialog";
import { AlertTriangle, Info, Menu, X } from "lucide-react";
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { PanelImperativeHandle } from "react-resizable-panels";
import { ErrorBoundary } from "../components/ErrorBoundary";
import { type GlobalView, LeftRail, type RepoBadgeCounts } from "../components/layout/LeftRail";
import { type OutboxFilter, OutboxView } from "../components/layout/OutboxView";
import { StatusBar } from "../components/layout/StatusBar";
import { useShellShortcuts } from "../components/layout/useShellShortcuts";
import type { SettingsTab } from "../components/SettingsView";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  Dialog,
  DialogContent,
  DialogTitle,
  type FeedbackToastItem,
  FeedbackToastStack,
  IconButton,
  LoadingState,
  ResizableGroup,
  ResizableHandle,
  ResizablePanel,
} from "../components/ui";
import { BrandMark } from "../design-system/icons/BrandMark";
import { summarizeDeliveryCounts } from "../lib/deliveryCounts";
import { subscribeEvent } from "../lib/events";
import {
  api,
  type DeliveryJob,
  type QueueItem,
  type Repository,
  type RepositoryRemovalImpact,
  type Template,
} from "../lib/ipc";
import { switchRepo } from "../lib/selection";

const ActivityView = lazy(() =>
  import("../components/ActivityView").then((m) => ({ default: m.ActivityView })),
);
const GitCheckScreen = lazy(() =>
  import("../components/GitCheckScreen").then((m) => ({ default: m.GitCheckScreen })),
);
const RepoView = lazy(() =>
  import("../components/RepoView").then((m) => ({ default: m.RepoView })),
);
const SettingsView = lazy(() =>
  import("../components/SettingsView").then((m) => ({ default: m.SettingsView })),
);
const TemplatesView = lazy(() =>
  import("../components/TemplatesView").then((m) => ({ default: m.TemplatesView })),
);
const CommandPalette = lazy(() =>
  import("../components/layout/CommandPalette").then((m) => ({ default: m.CommandPalette })),
);

const ONBOARDED_KEY = "gitoutbox.onboarded";
const LAST_VIEW_KEY = "gitoutbox.last_view";
const SIDEBAR_COLLAPSED_KEY = "gitoutbox.sidebar_collapsed";
const SIDEBAR_WIDTH_KEY = "gitoutbox.sidebar_width";

const SIDEBAR_DEFAULT_PX = 232;
const SIDEBAR_MIN_PX = 192;
const SIDEBAR_MAX_PX = 320;
const SIDEBAR_COLLAPSED_PX = 52;

type View = GlobalView | "repo";

function getTodayRange(): { from: number; to: number } {
  const now = new Date();
  const start = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const end = new Date(start);
  end.setDate(end.getDate() + 1);
  return { from: Math.floor(start.getTime() / 1000), to: Math.floor(end.getTime() / 1000) };
}

function getInitialView(): { view: View; repoId: number | null; outboxFilter: OutboxFilter } {
  try {
    const raw = localStorage.getItem(LAST_VIEW_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      const repoId = typeof parsed.repoId === "number" ? parsed.repoId : null;
      if (parsed.view === "today") return { view: "outbox", repoId, outboxFilter: "today" };
      if (parsed.view === "queues") return { view: "outbox", repoId, outboxFilter: "all" };
      if (
        parsed.view === "outbox" ||
        parsed.view === "activity" ||
        parsed.view === "templates" ||
        parsed.view === "settings" ||
        parsed.view === "repo"
      ) {
        const filter: OutboxFilter =
          parsed.outboxFilter === "today" ||
          parsed.outboxFilter === "upcoming" ||
          parsed.outboxFilter === "attention"
            ? parsed.outboxFilter
            : "all";
        return { view: parsed.view, repoId, outboxFilter: filter };
      }
    }
  } catch {}
  return { view: "outbox", repoId: null, outboxFilter: "all" };
}

function readStoredSidebarWidth(): number {
  try {
    const n = Number(localStorage.getItem(SIDEBAR_WIDTH_KEY));
    if (Number.isFinite(n) && n >= SIDEBAR_MIN_PX && n <= SIDEBAR_MAX_PX) {
      return Math.round(n);
    }
  } catch {}
  return SIDEBAR_DEFAULT_PX;
}

function readStoredCollapsed(): boolean {
  try {
    return localStorage.getItem(SIDEBAR_COLLAPSED_KEY) === "1";
  } catch {}
  return false;
}

export default function App() {
  const [onboarded, setOnboarded] = useState(() => {
    try {
      return localStorage.getItem(ONBOARDED_KEY) === "1";
    } catch {
      return false;
    }
  });
  const initial = useMemo(() => getInitialView(), []);
  const [repositories, setRepositories] = useState<Repository[]>([]);
  const [reposLoaded, setReposLoaded] = useState(false);
  const [view, setView] = useState<View>(initial.view);
  const [outboxFilter, setOutboxFilter] = useState<OutboxFilter>(initial.outboxFilter);
  const [repoId, setRepoId] = useState<number | null>(initial.repoId);
  const [activeBranch, setActiveBranch] = useState<string | null>(null);
  const [queueItemsState, setQueueItemsState] = useState<{
    repoId: number | null;
    items: QueueItem[];
  }>({ repoId: null, items: [] });
  const queueReqRef = useRef(0);
  const [templates, setTemplates] = useState<Template[]>([]);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [addError, setAddError] = useState<string | null>(null);
  const [addNotice, setAddNotice] = useState<string | null>(null);
  const [settingsInitialTab, setSettingsInitialTab] = useState<SettingsTab>("general");
  const [commandPaletteOpen, setCommandPaletteOpen] = useState(false);
  const [commandPaletteMounted, setCommandPaletteMounted] = useState(false);
  const [toasts, setToasts] = useState<FeedbackToastItem[]>([]);
  const toastIdRef = useRef(1);
  const pushToast = useCallback((message: string, tone: "info" | "success" = "info") => {
    const id = toastIdRef.current++;
    setToasts((prev) => [...prev.slice(-3), { id, message, tone }]);
  }, []);
  const dismissToast = useCallback((id: number) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);
  const noticeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const repoSearchInputRef = useRef<HTMLInputElement | null>(null);
  const sidebarPanelRef = useRef<PanelImperativeHandle | null>(null);

  const [repoToRemove, setRepoToRemove] = useState<RepositoryRemovalImpact | null>(null);
  const lastRepoToRemoveRef = useRef<RepositoryRemovalImpact | null>(null);
  if (repoToRemove) lastRepoToRemoveRef.current = repoToRemove;
  const displayedRepoToRemove = repoToRemove ?? lastRepoToRemoveRef.current;

  // Responsive sidebar state
  const [sidebarCollapsed, setSidebarCollapsed] = useState<boolean>(() => readStoredCollapsed());
  const [sidebarWidth, setSidebarWidth] = useState<number>(() => readStoredSidebarWidth());
  const [isNarrow, setIsNarrow] = useState<boolean>(() =>
    typeof window !== "undefined" ? window.innerWidth < 900 : false,
  );
  const [mobileNavOpen, setMobileNavOpen] = useState(false);

  // Scheduler + Outbox state
  const [schedulerPaused, setSchedulerPaused] = useState(false);
  const [schedulerBusy, setSchedulerBusy] = useState(false);
  const [todayItems, setTodayItems] = useState<QueueItem[]>([]);
  const [allScheduledItems, setAllScheduledItems] = useState<QueueItem[]>([]);
  const [allDeliveryJobs, setAllDeliveryJobs] = useState<DeliveryJob[]>([]);
  const [outboxLoading, setOutboxLoading] = useState(true);
  const [outboxError, setOutboxError] = useState<string | null>(null);

  const unifiedCounts = useMemo(
    () => summarizeDeliveryCounts(allScheduledItems, allDeliveryJobs),
    [allScheduledItems, allDeliveryJobs],
  );
  const pausedCount = unifiedCounts.attention;
  const pendingCount = unifiedCounts.scheduled;
  const nextScheduledTime = unifiedCounts.nextDeliveryTime;

  const repoCounts = useMemo(() => {
    const map = new Map<number, RepoBadgeCounts>();
    for (const repo of repositories) {
      const repoItems = allScheduledItems.filter((i) => i.repository_id === repo.id);
      const repoJobs = allDeliveryJobs.filter((j) => j.repository_id === repo.id);
      const c = summarizeDeliveryCounts(repoItems, repoJobs);
      if (c.scheduled > 0 || c.waiting > 0 || c.attention > 0) {
        map.set(repo.id, { pending: c.scheduled + c.waiting, attention: c.attention });
      }
    }
    return map;
  }, [repositories, allScheduledItems, allDeliveryJobs]);

  // Responsive breakpoint listener (< 900px overlay nav, 900–1099px compact rail)
  useEffect(() => {
    const onResize = () => {
      const w = window.innerWidth;
      setIsNarrow(w < 900);
      if (w >= 900) setMobileNavOpen(false);
    };
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  // Sync imperative panel collapse/expand with state
  useEffect(() => {
    const panel = sidebarPanelRef.current;
    if (!panel) return;
    if (sidebarCollapsed && !panel.isCollapsed()) {
      panel.collapse();
    } else if (!sidebarCollapsed && panel.isCollapsed()) {
      panel.expand();
    }
  }, [sidebarCollapsed]);

  // Persist last opened page / view
  useEffect(() => {
    if (!onboarded) return;
    try {
      localStorage.setItem(LAST_VIEW_KEY, JSON.stringify({ view, repoId, outboxFilter }));
    } catch {}
  }, [onboarded, view, repoId, outboxFilter]);

  // Auto-dismiss transient notices after 6 seconds.
  useEffect(() => {
    if (noticeTimerRef.current) clearTimeout(noticeTimerRef.current);
    if (addNotice) {
      noticeTimerRef.current = setTimeout(() => setAddNotice(null), 6000);
    }
    return () => {
      if (noticeTimerRef.current) clearTimeout(noticeTimerRef.current);
    };
  }, [addNotice]);

  const loadQueueItems = useCallback(() => {
    const reqId = ++queueReqRef.current;
    if (repoId == null) {
      setQueueItemsState({ repoId: null, items: [] });
      return;
    }
    const targetRepoId = repoId;
    api
      .listQueueItems(targetRepoId)
      .then((items) => {
        if (queueReqRef.current !== reqId) return;
        setQueueItemsState({ repoId: targetRepoId, items });
      })
      .catch(() => {
        if (queueReqRef.current !== reqId) return;
        setQueueItemsState({ repoId: targetRepoId, items: [] });
      });
  }, [repoId]);

  useEffect(loadQueueItems, [loadQueueItems]);

  const refreshRepos = useCallback(() => {
    api
      .listRepositories()
      .then((repos) => {
        setRepositories(repos);
        setReposLoaded(true);
        if (repoId != null && !repos.some((r) => r.id === repoId)) {
          setRepoId(null);
          setActiveBranch(null);
          setView("outbox");
        }
      })
      .catch(() => {
        setRepositories([]);
        setReposLoaded(true);
      });
  }, [repoId]);

  const refreshTemplates = useCallback(() => {
    api
      .listTemplates()
      .then(setTemplates)
      .catch(() => setTemplates([]));
  }, []);

  const loadTodayItems = useCallback(() => {
    const { from, to } = getTodayRange();
    api
      .listAllScheduledItems(from, to)
      .then(setTodayItems)
      .catch(() => setTodayItems([]));
  }, []);

  const hasLoadedOutboxRef = useRef(false);
  const loadAllScheduledItems = useCallback((opts?: { silent?: boolean }) => {
    if (!opts?.silent && !hasLoadedOutboxRef.current) {
      setOutboxLoading(true);
    }
    setOutboxError(null);
    Promise.all([
      api.listAllScheduledItems(),
      api.listDeliveryJobs().catch(() => [] as DeliveryJob[]),
    ])
      .then(([items, jobs]) => {
        hasLoadedOutboxRef.current = true;
        setAllScheduledItems(items);
        setAllDeliveryJobs(jobs);
        setOutboxLoading(false);
      })
      .catch((e) => {
        setOutboxError(String(e));
        setOutboxLoading(false);
      });
  }, []);

  const refreshSchedulerPaused = useCallback(() => {
    api
      .getSchedulerPaused()
      .then(setSchedulerPaused)
      .catch(() => {});
  }, []);

  useEffect(() => {
    if (!onboarded) return;
    refreshRepos();
    refreshTemplates();
    loadTodayItems();
    loadAllScheduledItems();
    refreshSchedulerPaused();
  }, [
    onboarded,
    refreshRepos,
    refreshTemplates,
    loadTodayItems,
    loadAllScheduledItems,
    refreshSchedulerPaused,
  ]);

  // Quietly warm lazy view chunks after startup so navigation never flashes a fallback.
  useEffect(() => {
    if (!onboarded) return;
    const warm = () => {
      void import("../components/RepoView");
      void import("../components/SettingsView");
      void import("../components/TemplatesView");
      void import("../components/ActivityView");
      void import("../features/diff-viewer/DiffViewer");
      void import("../features/composer/BatchCommitBuilder");
    };
    const w = window as Window & {
      requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
      cancelIdleCallback?: (id: number) => void;
    };
    if (typeof w.requestIdleCallback === "function") {
      const idleId = w.requestIdleCallback(warm, { timeout: 1500 });
      return () => w.cancelIdleCallback?.(idleId);
    }
    const timerId = window.setTimeout(warm, 350);
    return () => window.clearTimeout(timerId);
  }, [onboarded]);

  // Phase 5H: subscribe to typed backend invalidation events with burst debouncing.
  useEffect(() => {
    const unsubQueue = subscribeEvent("queue:changed", () => {
      refreshRepos();
      loadAllScheduledItems({ silent: true });
      loadTodayItems();
    });
    const unsubJob = subscribeEvent("job:updated", () => {
      loadAllScheduledItems({ silent: true });
      loadTodayItems();
    });
    const unsubSched = subscribeEvent("scheduler:state", (p) => {
      setSchedulerPaused(p.paused);
    });
    const unsubAct = subscribeEvent("activity:appended", () => {
      loadAllScheduledItems({ silent: true });
    });
    return () => {
      unsubQueue();
      unsubJob();
      unsubSched();
      unsubAct();
    };
  }, [refreshRepos, loadAllScheduledItems, loadTodayItems]);

  const completeOnboarding = () => {
    try {
      localStorage.setItem(ONBOARDED_KEY, "1");
    } catch {}
    setOnboarded(true);
    refreshRepos();
  };

  const handleReplayOnboarding = () => {
    try {
      localStorage.removeItem(ONBOARDED_KEY);
    } catch {}
    setOnboarded(false);
  };

  const toggleSidebar = useCallback(() => {
    if (isNarrow) {
      setMobileNavOpen((prev) => !prev);
      return;
    }
    setSidebarCollapsed((prev) => {
      const next = !prev;
      try {
        localStorage.setItem(SIDEBAR_COLLAPSED_KEY, next ? "1" : "0");
      } catch {}
      return next;
    });
  }, [isNarrow]);

  const selectGlobalView = useCallback((v: GlobalView) => {
    setView(v);
    setMobileNavOpen(false);
  }, []);

  const switchToRepo = useCallback(
    (id: number) => {
      setSelected((prev) => switchRepo({ repoId, selected: prev }, id).selected);
      if (repoId !== id) setActiveBranch(null);
      setRepoId(id);
      setView("repo");
      setMobileNavOpen(false);
    },
    [repoId],
  );

  const handleReviewPaused = useCallback(() => {
    const firstPaused = allScheduledItems.find(
      (i) => i.status === "Paused" || i.status === "Failed",
    );
    if (firstPaused) {
      switchToRepo(firstPaused.repository_id);
    }
  }, [allScheduledItems, switchToRepo]);

  const handleToggleScheduler = useCallback(async () => {
    setSchedulerBusy(true);
    const next = !schedulerPaused;
    setSchedulerPaused(next);
    try {
      const confirmed = await api.setSchedulerPaused(next);
      setSchedulerPaused(confirmed);
    } catch (e) {
      setSchedulerPaused(!next);
      setAddError(String(e));
    } finally {
      setSchedulerBusy(false);
    }
  }, [schedulerPaused]);

  const focusContextualSearch = useCallback(() => {
    const contextual = document.querySelector<HTMLInputElement>('[data-search-input="true"]');
    if (contextual) {
      contextual.focus();
      contextual.select();
      return;
    }
    if (sidebarCollapsed && !isNarrow) {
      setSidebarCollapsed(false);
      setTimeout(() => repoSearchInputRef.current?.focus(), 60);
    } else {
      repoSearchInputRef.current?.focus();
    }
  }, [sidebarCollapsed, isNarrow]);

  useShellShortcuts({
    onToggleSidebar: toggleSidebar,
    onOpenSettings: () => selectGlobalView("settings"),
    onSelectOutbox: () => selectGlobalView("outbox"),
    onSelectActivity: () => selectGlobalView("activity"),
    onSelectTemplates: () => selectGlobalView("templates"),
    onFocusSearch: focusContextualSearch,
    onToggleCommandPalette: () => {
      setCommandPaletteMounted(true);
      setCommandPaletteOpen((prev) => !prev);
    },
  });

  const openSettingsAt = useCallback(
    (tab: SettingsTab) => {
      setSettingsInitialTab(tab);
      selectGlobalView("settings");
    },
    [selectGlobalView],
  );

  const addRepository = useCallback(async () => {
    setAddError(null);
    setAddNotice(null);
    try {
      const picked = await open({
        directory: true,
        multiple: false,
        title: "Add local repository",
      });
      if (typeof picked !== "string") return;
      const result = await api.addRepository(picked);
      refreshRepos();
      switchToRepo(result.repository.id);
      if (result.already_exists) {
        setAddNotice(`"${result.repository.name}" is already added.`);
      }
    } catch (e) {
      setAddError(String(e));
    }
  }, [refreshRepos, switchToRepo]);

  const handleRefreshRepo = useCallback(
    (id: number) => {
      if (repoId === id) {
        loadQueueItems();
      }
      loadTodayItems();
      loadAllScheduledItems({ silent: true });
    },
    [repoId, loadQueueItems, loadTodayItems, loadAllScheduledItems],
  );

  const handleOpenInExplorer = useCallback(async (path: string) => {
    try {
      await api.openInExplorer(path);
    } catch (e) {
      setAddError(String(e));
    }
  }, []);

  const handleRemoveRepoInit = useCallback(async (id: number, name: string) => {
    try {
      const impact = await api.getRepositoryRemovalImpact(id);
      setRepoToRemove(impact);
    } catch {
      setRepoToRemove({
        repository_id: id,
        repository_name: name,
        draft_count: 0,
        scheduled_count: 0,
        active_jobs_count: 0,
        uncertain_count: 0,
        running_count: 0,
        recurring_rules_count: 0,
        snapshots_count: 0,
        referenced_snapshot_bytes: 0,
        reclaimable_snapshot_bytes: 0,
        can_remove: true,
        block_reason: null,
      });
    }
  }, []);

  const handleRemoveRepoConfirm = useCallback(async () => {
    if (!repoToRemove?.can_remove) return;
    try {
      await api.removeRepository(repoToRemove.repository_id);
      if (repoId === repoToRemove.repository_id) {
        setRepoId(null);
        setActiveBranch(null);
        setView("outbox");
        setSelected(new Set());
      }
      refreshRepos();
      loadTodayItems();
      loadAllScheduledItems();
    } catch (e) {
      setAddError(String(e));
    }
    setRepoToRemove(null);
  }, [repoToRemove, repoId, refreshRepos, loadTodayItems, loadAllScheduledItems]);

  if (!onboarded) {
    return (
      <div className="h-screen bg-[var(--color-canvas)]">
        <ErrorBoundary
          scope="Setup guide"
          onReset={completeOnboarding}
          resetLabel="Skip to workspace"
        >
          <Suspense fallback={<LoadingState label="Loading setup guide…" rows={4} />}>
            <GitCheckScreen onContinue={completeOnboarding} />
          </Suspense>
        </ErrorBoundary>
      </div>
    );
  }

  const activeRepo = repoId != null ? (repositories.find((r) => r.id === repoId) ?? null) : null;
  const activeQueueItems =
    activeRepo != null && queueItemsState.repoId === activeRepo.id ? queueItemsState.items : [];
  const waitingForInitialRepo = view === "repo" && repoId != null && !reposLoaded;

  const railNode = (collapsed: boolean, onToggle?: () => void) => (
    <LeftRail
      view={view}
      repoId={repoId}
      repositories={repositories}
      collapsed={collapsed}
      onToggleCollapse={onToggle}
      outboxPendingCount={pendingCount}
      outboxAttentionCount={pausedCount}
      repoCounts={repoCounts}
      repoSearchInputRef={repoSearchInputRef}
      onSelectView={selectGlobalView}
      onSelectRepo={switchToRepo}
      onAddRepo={addRepository}
      onRefreshRepo={handleRefreshRepo}
      onOpenInExplorer={handleOpenInExplorer}
      onRemoveRepo={handleRemoveRepoInit}
      onReplayOnboarding={handleReplayOnboarding}
    />
  );

  const mainContent = (
    <main className="flex h-full min-h-0 min-w-0 flex-1 flex-col bg-[var(--color-workspace)]">
      {/* Compact mobile nav trigger bar (< 900px) */}
      {isNarrow && (
        <div className="flex h-11 shrink-0 items-center justify-between border-b border-[var(--color-border-subtle)] bg-[var(--color-sidebar)] px-3">
          <div className="flex items-center gap-2.5">
            <IconButton
              label="Open navigation"
              size="icon-sm"
              onClick={() => setMobileNavOpen(true)}
            >
              <Menu aria-hidden="true" strokeWidth={1.75} />
            </IconButton>
            <BrandMark size={19} />
          </div>
        </div>
      )}

      {addError && (
        <div
          role="alert"
          className="flex w-full shrink-0 items-center gap-2 border-b border-[var(--color-border-subtle)] bg-[color-mix(in_srgb,var(--color-error)_10%,transparent)] px-4 py-2 text-[12px] text-[var(--color-error)]"
        >
          <AlertTriangle className="size-4 shrink-0" aria-hidden="true" />
          <span className="min-w-0 flex-1 break-words">{addError}</span>
          <IconButton label="Dismiss error" size="icon-sm" onClick={() => setAddError(null)}>
            <X className="size-3.5" aria-hidden="true" />
          </IconButton>
        </div>
      )}

      {addNotice && (
        <div
          role="status"
          className="flex w-full shrink-0 items-center gap-2 border-b border-[var(--color-border-subtle)] bg-[color-mix(in_srgb,var(--color-brand)_12%,transparent)] px-4 py-2 text-[12px] text-[var(--color-text)]"
        >
          <Info className="size-4 shrink-0 text-[var(--color-accent)]" aria-hidden="true" />
          <span className="min-w-0 flex-1">{addNotice}</span>
          <IconButton label="Dismiss notice" size="icon-sm" onClick={() => setAddNotice(null)}>
            <X className="size-3.5" aria-hidden="true" />
          </IconButton>
        </div>
      )}

      <div className="min-h-0 flex-1 overflow-hidden">
        {waitingForInitialRepo ? (
          <div className="h-full p-[var(--workspace-pad)]">
            <LoadingState label="Restoring repository…" rows={6} />
          </div>
        ) : view === "repo" && activeRepo ? (
          <div key={`repo-${activeRepo.id}`} className="h-full min-h-0 animate-viewEnter">
            <ErrorBoundary
              scope={activeRepo.name}
              variant="workspace"
              onReset={() => selectGlobalView("outbox")}
            >
              <Suspense fallback={<LoadingState label="Loading repository…" rows={6} />}>
                <RepoView
                  key={activeRepo.id}
                  repo={activeRepo}
                  queueItems={activeQueueItems}
                  selected={selected}
                  onSelectionChange={setSelected}
                  onBranchChange={setActiveBranch}
                  onQueueChanged={() => {
                    loadQueueItems();
                    loadTodayItems();
                    loadAllScheduledItems({ silent: true });
                  }}
                  templates={templates}
                  onOpenSettings={() => openSettingsAt("scheduling")}
                />
              </Suspense>
            </ErrorBoundary>
          </div>
        ) : view === "settings" ? (
          <div key="settings" className="h-full min-h-0 animate-viewEnter">
            <ErrorBoundary
              scope="Settings"
              variant="workspace"
              onReset={() => selectGlobalView("outbox")}
            >
              <Suspense fallback={<LoadingState label="Loading settings…" rows={6} />}>
                <SettingsView
                  initialTab={settingsInitialTab}
                  repositories={repositories}
                  onSelectRepo={switchToRepo}
                  onRepositoriesChanged={() => {
                    refreshRepos();
                    loadTodayItems();
                    loadAllScheduledItems({ silent: true });
                  }}
                  onReplayOnboarding={handleReplayOnboarding}
                  onNotify={(msg) => pushToast(msg, "success")}
                />
              </Suspense>
            </ErrorBoundary>
          </div>
        ) : view === "templates" ? (
          <div key="templates" className="h-full min-h-0 animate-viewEnter">
            <ErrorBoundary
              scope="Templates"
              variant="workspace"
              onReset={() => selectGlobalView("outbox")}
            >
              <Suspense fallback={<LoadingState label="Loading templates…" rows={6} />}>
                <TemplatesView
                  templates={templates}
                  onRefresh={refreshTemplates}
                  onCreate={async (name, template) => {
                    await api.createTemplate(name, template);
                  }}
                  onUpdate={async (name, template) => {
                    await api.updateTemplate(name, template);
                  }}
                  onDuplicate={async (sourceName) => {
                    await api.duplicateTemplate(sourceName);
                  }}
                  onDelete={async (name) => {
                    await api.deleteTemplate(name);
                  }}
                />
              </Suspense>
            </ErrorBoundary>
          </div>
        ) : view === "activity" ? (
          <div key="activity" className="h-full min-h-0 animate-viewEnter">
            <ErrorBoundary
              scope="Activity"
              variant="workspace"
              onReset={() => selectGlobalView("outbox")}
            >
              <Suspense fallback={<LoadingState label="Loading activity…" rows={6} />}>
                <ActivityView repositories={repositories} onSelectRepo={switchToRepo} />
              </Suspense>
            </ErrorBoundary>
          </div>
        ) : (
          <div key="outbox" className="h-full min-h-0 animate-viewEnter">
            <ErrorBoundary scope="Outbox" variant="workspace">
              <OutboxView
                allItems={allScheduledItems}
                todayItems={todayItems}
                deliveryJobs={allDeliveryJobs}
                repositories={repositories}
                filter={outboxFilter}
                loading={outboxLoading}
                error={outboxError}
                onFilterChange={setOutboxFilter}
                onAddRepo={addRepository}
                onOpenRepo={switchToRepo}
                onRefresh={() => {
                  loadTodayItems();
                  loadAllScheduledItems({ silent: true });
                  refreshSchedulerPaused();
                }}
              />
            </ErrorBoundary>
          </div>
        )}
      </div>
    </main>
  );

  return (
    <div className="flex h-screen w-screen flex-col overflow-hidden bg-[var(--color-canvas)] animate-appStartup">
      <div className="min-h-0 flex-1 overflow-hidden">
        {isNarrow ? (
          mainContent
        ) : (
          <ResizableGroup
            orientation="horizontal"
            className="h-full w-full"
            resizeTargetMinimumSize={{ coarse: 12, fine: 6 }}
            onLayoutChanged={(layout) => {
              const size = layout.sidebar;
              if (typeof size === "number" && size >= SIDEBAR_MIN_PX && size <= SIDEBAR_MAX_PX) {
                setSidebarWidth(Math.round(size));
                try {
                  localStorage.setItem(SIDEBAR_WIDTH_KEY, String(Math.round(size)));
                } catch {}
              }
            }}
          >
            <ResizablePanel
              id="sidebar"
              panelRef={sidebarPanelRef}
              defaultSize={sidebarCollapsed ? SIDEBAR_COLLAPSED_PX : sidebarWidth}
              minSize={SIDEBAR_MIN_PX}
              maxSize={SIDEBAR_MAX_PX}
              collapsedSize={SIDEBAR_COLLAPSED_PX}
              collapsible
              groupResizeBehavior="preserve-pixel-size"
              onResize={(size) => {
                const isNowCollapsed = size.inPixels <= SIDEBAR_COLLAPSED_PX + 2;
                if (isNowCollapsed !== sidebarCollapsed) {
                  setSidebarCollapsed(isNowCollapsed);
                  try {
                    localStorage.setItem(SIDEBAR_COLLAPSED_KEY, isNowCollapsed ? "1" : "0");
                  } catch {}
                }
              }}
              className="min-h-0 overflow-hidden"
            >
              {railNode(sidebarCollapsed, toggleSidebar)}
            </ResizablePanel>

            <ResizableHandle
              aria-label="Resize sidebar"
              onDoubleClick={() => {
                setSidebarCollapsed(false);
                setSidebarWidth(SIDEBAR_DEFAULT_PX);
                sidebarPanelRef.current?.resize(SIDEBAR_DEFAULT_PX);
                try {
                  localStorage.setItem(SIDEBAR_COLLAPSED_KEY, "0");
                  localStorage.setItem(SIDEBAR_WIDTH_KEY, String(SIDEBAR_DEFAULT_PX));
                } catch {}
              }}
            />

            <ResizablePanel id="workspace" minSize={320} className="min-h-0 overflow-hidden">
              {mainContent}
            </ResizablePanel>
          </ResizableGroup>
        )}
      </div>

      <StatusBar
        schedulerPaused={schedulerPaused}
        schedulerBusy={schedulerBusy}
        onToggleScheduler={handleToggleScheduler}
        activeRepoName={view === "repo" && activeRepo ? activeRepo.name : null}
        activeBranch={view === "repo" && activeRepo ? activeBranch : null}
        pendingCount={pendingCount}
        pausedCount={pausedCount}
        nextScheduledTime={nextScheduledTime}
        onReviewPaused={handleReviewPaused}
      />

      {/* Temporary navigation drawer below 900px */}
      <Dialog open={mobileNavOpen} onOpenChange={setMobileNavOpen}>
        <DialogContent
          showClose={false}
          slide="left"
          className="left-0 top-0 h-screen max-h-screen w-[248px] max-w-[85vw] translate-x-0 translate-y-0 rounded-none border-r border-[var(--color-border)] p-0"
        >
          <DialogTitle className="sr-only">Navigation menu</DialogTitle>
          {railNode(false, () => setMobileNavOpen(false))}
        </DialogContent>
      </Dialog>

      {/* Command Palette (Ctrl+K) — kept mounted after first open so exit animation runs cleanly */}
      {commandPaletteMounted && (
        <ErrorBoundary
          scope="Command palette"
          variant="workspace"
          onReset={() => setCommandPaletteOpen(false)}
        >
          <Suspense fallback={null}>
            <CommandPalette
              open={commandPaletteOpen}
              onOpenChange={setCommandPaletteOpen}
              repositories={repositories}
              schedulerPaused={schedulerPaused}
              onSelectView={selectGlobalView}
              onSelectRepo={switchToRepo}
              onAddRepo={addRepository}
              onToggleScheduler={handleToggleScheduler}
              onRefreshAll={() => {
                refreshRepos();
                loadTodayItems();
                loadAllScheduledItems({ silent: true });
                refreshSchedulerPaused();
                pushToast("Refreshed repositories and outbox");
              }}
              onReplayOnboarding={handleReplayOnboarding}
              onOpenSettingsTab={(tab) => openSettingsAt(tab)}
            />
          </Suspense>
        </ErrorBoundary>
      )}

      <FeedbackToastStack items={toasts} onDismiss={dismissToast} />

      {/* Repository removal impact confirmation (Phase 6C) */}
      <AlertDialog
        open={repoToRemove != null}
        onOpenChange={(openState) => {
          if (!openState) setRepoToRemove(null);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Remove {displayedRepoToRemove?.repository_name}?</AlertDialogTitle>
            <AlertDialogDescription asChild>
              {displayedRepoToRemove && (
                <div className="space-y-3 text-[12px]">
                  <p>
                    Your local repository folder, Git history, and any snapshot blobs shared with
                    other repositories will <strong>not</strong> be deleted.
                  </p>
                  <dl className="grid grid-cols-2 gap-x-4 gap-y-1.5 rounded-[8px] border border-[var(--color-border-subtle)] bg-[var(--color-workspace)] p-3 text-[11px] tabular-nums">
                    <div className="flex justify-between">
                      <dt className="text-[var(--color-tertiary)]">Drafts</dt>
                      <dd className="font-medium text-[var(--color-text)]">
                        {displayedRepoToRemove.draft_count}
                      </dd>
                    </div>
                    <div className="flex justify-between">
                      <dt className="text-[var(--color-tertiary)]">Scheduled</dt>
                      <dd className="font-medium text-[var(--color-text)]">
                        {displayedRepoToRemove.scheduled_count}
                      </dd>
                    </div>
                    <div className="flex justify-between">
                      <dt className="text-[var(--color-tertiary)]">Active jobs</dt>
                      <dd className="font-medium text-[var(--color-text)]">
                        {displayedRepoToRemove.active_jobs_count}
                      </dd>
                    </div>
                    <div className="flex justify-between">
                      <dt className="text-[var(--color-tertiary)]">Recurring rules</dt>
                      <dd className="font-medium text-[var(--color-text)]">
                        {displayedRepoToRemove.recurring_rules_count}
                      </dd>
                    </div>
                    <div className="flex justify-between">
                      <dt className="text-[var(--color-tertiary)]">Snapshots</dt>
                      <dd className="font-medium text-[var(--color-text)]">
                        {displayedRepoToRemove.snapshots_count}
                      </dd>
                    </div>
                    <div className="flex justify-between">
                      <dt className="text-[var(--color-tertiary)]">Reclaimable</dt>
                      <dd className="font-medium text-[var(--color-text)]">
                        {(displayedRepoToRemove.reclaimable_snapshot_bytes / 1024).toFixed(1)} KB
                      </dd>
                    </div>
                    <div className="col-span-2 flex justify-between border-t border-[var(--color-border-subtle)] pt-1.5">
                      <dt className="text-[var(--color-tertiary)]">Referenced snapshot storage</dt>
                      <dd className="font-medium text-[var(--color-text)]">
                        {(displayedRepoToRemove.referenced_snapshot_bytes / 1024).toFixed(1)} KB
                      </dd>
                    </div>
                  </dl>
                  {!displayedRepoToRemove.can_remove && (
                    <p
                      role="alert"
                      className="rounded-[7px] border border-[color-mix(in_srgb,var(--color-error)_35%,transparent)] bg-[color-mix(in_srgb,var(--color-error)_10%,transparent)] px-3 py-2 text-[11px] text-[var(--color-error)]"
                    >
                      {displayedRepoToRemove.block_reason ||
                        `Blocked: ${displayedRepoToRemove.running_count} running and ${displayedRepoToRemove.uncertain_count} uncertain operation(s) must finish or be resolved before removal.`}
                    </p>
                  )}
                </div>
              )}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              disabled={!displayedRepoToRemove?.can_remove}
              onClick={handleRemoveRepoConfirm}
            >
              Remove
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
