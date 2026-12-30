import {
  AlertTriangle,
  Calendar,
  CalendarClock,
  CheckCircle2,
  Clock,
  FileText,
  GitBranch,
  Inbox,
  List,
  Plus,
  RefreshCw,
  Upload,
  XCircle,
} from "lucide-react";
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useAppearance } from "../../design-system/themes/themeEngine";
import {
  formatDeliveryModeLabel,
  formatShortTime,
  formatStatusLabel,
  isAttentionStatus,
} from "../../features/scheduling/scheduleUtils";
import type { QueueItem, Repository } from "../../lib/ipc";
import { cn } from "../../lib/utils";
import {
  Badge,
  Button,
  Dialog,
  DialogContent,
  DialogTitle,
  EmptyState,
  ErrorState,
  LoadingState,
  SearchInput,
  StatusIndicator,
  type StatusTone,
} from "../ui";
import { DeliveryInspector } from "./DeliveryInspector";
import { WorkflowIllustration } from "./WorkflowIllustration";

const OutboxCalendarView = lazy(() =>
  import("../../features/outbox/OutboxCalendarAndList").then((m) => ({
    default: m.OutboxCalendarView,
  })),
);
const OutboxListView = lazy(() =>
  import("../../features/outbox/OutboxCalendarAndList").then((m) => ({
    default: m.OutboxListView,
  })),
);

const DeliveryJobsPanel = lazy(() =>
  import("../../features/delivery/DeliveryJobsPanel").then((m) => ({
    default: m.DeliveryJobsPanel,
  })),
);

type OutboxViewMode = "timeline" | "calendar" | "list" | "jobs";
const OUTBOX_VIEW_KEY = "gitoutbox.outbox_view";

export type OutboxFilter = "all" | "today" | "upcoming" | "attention";

const ACTIVE_OUTBOX_STATUSES = new Set([
  "Scheduled",
  "Paused",
  "Failed",
  "Running",
  "PushPending",
  "Validating",
  "Staging",
  "Committing",
  "Pushing",
]);

const FILTER_OPTIONS: { id: OutboxFilter; label: string }[] = [
  { id: "all", label: "All active" },
  { id: "today", label: "Today" },
  { id: "upcoming", label: "Upcoming" },
  { id: "attention", label: "Needs attention" },
];

export function getOutboxDayBounds(now: Date = new Date()): { start: number; end: number } {
  const start = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const end = new Date(start);
  end.setDate(end.getDate() + 1);
  return {
    start: Math.floor(start.getTime() / 1000),
    end: Math.floor(end.getTime() / 1000),
  };
}

export function isItemInToday(item: QueueItem, now: Date = new Date()): boolean {
  if (!ACTIVE_OUTBOX_STATUSES.has(item.status) || item.scheduled_time == null) return false;
  const { start, end } = getOutboxDayBounds(now);
  return item.scheduled_time >= start && item.scheduled_time < end;
}

export function isItemUpcoming(item: QueueItem, now: Date = new Date()): boolean {
  if (item.status !== "Scheduled" || item.scheduled_time == null) return false;
  const { end } = getOutboxDayBounds(now);
  return item.scheduled_time >= end;
}

export function isItemNeedsAttention(item: QueueItem): boolean {
  return isAttentionStatus(item.status);
}

function getDayGroupLabel(scheduledTime: number | null): { title: string; subtitle: string } {
  if (!scheduledTime) return { title: "Pending", subtitle: "Unscheduled" };
  const date = new Date(scheduledTime * 1000);
  const now = new Date();
  const startToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const startTomorrow = startToday + 86_400_000;
  const startTarget = new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
  const shortDate = date.toLocaleDateString([], {
    weekday: "short",
    month: "short",
    day: "numeric",
  });

  if (startTarget === startToday) return { title: "Today", subtitle: shortDate };
  if (startTarget === startTomorrow) return { title: "Tomorrow", subtitle: shortDate };
  return {
    title: date.toLocaleDateString([], { month: "short", day: "numeric" }),
    subtitle: date.toLocaleDateString([], { weekday: "long" }),
  };
}

function getStatusMeta(status: string): {
  tone: StatusTone;
  label: string;
  icon: typeof Clock;
  nodeClass: string;
} {
  switch (status) {
    case "Paused":
      return {
        tone: "warning",
        label: "Paused",
        icon: AlertTriangle,
        nodeClass:
          "border-[color-mix(in_srgb,var(--color-warning)_40%,transparent)] bg-[color-mix(in_srgb,var(--color-warning)_14%,var(--color-elevated))] text-[var(--color-warning)]",
      };
    case "Failed":
      return {
        tone: "error",
        label: "Failed",
        icon: XCircle,
        nodeClass:
          "border-[color-mix(in_srgb,var(--color-error)_40%,transparent)] bg-[color-mix(in_srgb,var(--color-error)_14%,var(--color-elevated))] text-[var(--color-error)]",
      };
    case "Validating":
    case "Staging":
    case "Committing":
    case "Pushing":
      return {
        tone: "processing",
        label: status,
        icon: Upload,
        nodeClass:
          "border-[color-mix(in_srgb,var(--color-processing)_40%,transparent)] bg-[color-mix(in_srgb,var(--color-processing)_14%,var(--color-elevated))] text-[var(--color-processing)]",
      };
    case "Completed":
    case "Delivered":
      return {
        tone: "success",
        label: status,
        icon: CheckCircle2,
        nodeClass:
          "border-[color-mix(in_srgb,var(--color-success)_40%,transparent)] bg-[color-mix(in_srgb,var(--color-success)_14%,var(--color-elevated))] text-[var(--color-success)]",
      };
    default:
      return {
        tone: "info",
        label: formatStatusLabel(status),
        icon: Clock,
        nodeClass:
          "border-[var(--color-border)] bg-[var(--color-elevated)] text-[var(--color-info)]",
      };
  }
}

export function OutboxView({
  allItems,
  todayItems,
  repositories,
  filter,
  loading = false,
  error = null,
  onFilterChange,
  onAddRepo,
  onOpenRepo,
  onRefresh,
  initialSelectedId = null,
}: {
  allItems: QueueItem[];
  todayItems: QueueItem[];
  repositories: Repository[];
  filter: OutboxFilter;
  loading?: boolean;
  error?: string | null;
  onFilterChange: (f: OutboxFilter) => void;
  onAddRepo: () => void;
  onOpenRepo: (repoId: number) => void;
  onRefresh: () => void;
  initialSelectedId?: number | null;
}) {
  const { timeFormat } = useAppearance();
  const [query, setQuery] = useState("");
  const [selectedId, setSelectedId] = useState<number | null>(initialSelectedId);
  const [viewMode, setViewMode] = useState<OutboxViewMode>(() => {
    try {
      const saved = localStorage.getItem(OUTBOX_VIEW_KEY);
      if (saved === "timeline" || saved === "calendar" || saved === "list" || saved === "jobs")
        return saved;
    } catch {}
    return "timeline";
  });
  const handleViewModeChange = (next: OutboxViewMode) => {
    setViewMode(next);
    try {
      localStorage.setItem(OUTBOX_VIEW_KEY, next);
    } catch {}
  };
  const contentContainerRef = useRef<HTMLDivElement | null>(null);
  const [containerWidth, setContainerWidth] = useState<number>(1120);
  const [jobCounts, setJobCounts] = useState<{ active: number; attention: number }>({
    active: 0,
    attention: 0,
  });
  const handleJobsChanged = useCallback((active: number, attention: number) => {
    setJobCounts((prev) =>
      prev.active === active && prev.attention === attention ? prev : { active, attention },
    );
  }, []);
  const lastTriggerRef = useRef<HTMLButtonElement | null>(null);
  const repoMap = useMemo(() => new Map(repositories.map((r) => [r.id, r])), [repositories]);

  // Adapt inspector mode to actual available workspace width (responds to sidebar resize & scaling).
  useEffect(() => {
    const el = contentContainerRef.current;
    if (!el || typeof ResizeObserver === "undefined") {
      setContainerWidth(typeof window !== "undefined" ? window.innerWidth - 240 : 1120);
      return;
    }
    const update = () => {
      const w = el.getBoundingClientRect().width;
      if (w > 0) setContainerWidth(w);
    };
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const isWideInspector = containerWidth >= 960;
  const isCompactTimeline = containerWidth < 1160 && isWideInspector;

  // Close inspector on Escape when docked inline (Radix handles overlay Escape).
  useEffect(() => {
    if (selectedId == null || !isWideInspector) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !document.querySelector('[role="dialog"], [role="alertdialog"]')) {
        setSelectedId(null);
        lastTriggerRef.current?.focus();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [selectedId, isWideInspector]);

  const activeItems = useMemo(
    () => allItems.filter((i) => ACTIVE_OUTBOX_STATUSES.has(i.status)),
    [allItems],
  );

  const activeTodayItems = useMemo(
    () => todayItems.filter((i) => ACTIVE_OUTBOX_STATUSES.has(i.status)),
    [todayItems],
  );

  const counts = useMemo(() => {
    const attention = activeItems.filter(isItemNeedsAttention).length;
    const scheduled = activeItems.filter((i) => i.status === "Scheduled").length;
    const upcoming = activeItems.filter((i) => isItemUpcoming(i)).length;
    const nextItem = activeItems
      .filter((i) => i.status === "Scheduled" && i.scheduled_time != null)
      .sort((a, b) => (a.scheduled_time ?? 0) - (b.scheduled_time ?? 0))[0];
    return {
      all: activeItems.length,
      scheduled,
      today: activeTodayItems.length,
      upcoming,
      attention,
      nextTime: nextItem?.scheduled_time ?? null,
    };
  }, [activeItems, activeTodayItems]);

  const filteredItems = useMemo(() => {
    let source: QueueItem[];
    switch (filter) {
      case "today":
        source = activeTodayItems;
        break;
      case "upcoming":
        source = activeItems.filter((i) => isItemUpcoming(i));
        break;
      case "attention":
        source = activeItems.filter(isItemNeedsAttention);
        break;
      default:
        source = activeItems;
        break;
    }

    const q = query.trim().toLowerCase();
    const list = q
      ? source.filter((item) => {
          const repoName = repoMap.get(item.repository_id)?.name ?? "";
          return (
            item.commit_message.toLowerCase().includes(q) ||
            item.title.toLowerCase().includes(q) ||
            item.target_branch.toLowerCase().includes(q) ||
            repoName.toLowerCase().includes(q)
          );
        })
      : source;

    return [...list].sort((a, b) => (a.scheduled_time ?? 0) - (b.scheduled_time ?? 0));
  }, [activeItems, activeTodayItems, filter, query, repoMap]);

  const selectedItem = useMemo(
    () =>
      selectedId != null
        ? (activeItems.find((i) => i.id === selectedId) ??
          activeTodayItems.find((i) => i.id === selectedId) ??
          null)
        : null,
    [activeItems, activeTodayItems, selectedId],
  );

  const grouped = useMemo(() => {
    const map = new Map<string, { title: string; subtitle: string; items: QueueItem[] }>();
    for (const item of filteredItems) {
      const { title, subtitle } = getDayGroupLabel(item.scheduled_time);
      const key = `${title}|${subtitle}`;
      const existing = map.get(key);
      if (existing) existing.items.push(item);
      else map.set(key, { title, subtitle, items: [item] });
    }
    return [...map.values()];
  }, [filteredItems]);

  const summaryParts: string[] = [];
  if (viewMode === "jobs") {
    summaryParts.push(`${jobCounts.active} active job${jobCounts.active === 1 ? "" : "s"}`);
    if (jobCounts.attention > 0) {
      summaryParts.push(`${jobCounts.attention} need attention`);
    }
  } else {
    summaryParts.push(`${counts.scheduled} scheduled`);
    if (counts.nextTime != null) {
      summaryParts.push(`Next delivery at ${formatShortTime(counts.nextTime, timeFormat)}`);
    }
    if (jobCounts.active > 0) {
      summaryParts.push(`${jobCounts.active} delivery job${jobCounts.active === 1 ? "" : "s"}`);
    }
  }
  const summaryText =
    viewMode === "jobs"
      ? jobCounts.active === 0
        ? "No active delivery jobs"
        : summaryParts.join(" · ")
      : counts.all === 0 && jobCounts.active === 0
        ? "No active deliveries queued"
        : summaryParts.join(" · ");

  const handleCloseInspector = () => {
    setSelectedId(null);
    lastTriggerRef.current?.focus();
  };

  if (repositories.length === 0) {
    return (
      <div className="h-full bg-[var(--color-workspace)] p-[var(--workspace-pad)]">
        <div className="panel-surface flex h-full flex-col items-center justify-center p-8 text-center">
          <WorkflowIllustration className="mb-5" />
          <h2 className="text-[22px] leading-7 font-semibold tracking-[-0.02em] text-[var(--color-text)]">
            Your local commit outbox is ready
          </h2>
          <p className="mt-2 max-w-[420px] text-[14px] leading-[22px] text-[var(--color-secondary)]">
            Add a local Git repository to review changes, organize draft commits, and schedule
            reliable delivery.
          </p>
          <Button variant="primary" onClick={onAddRepo} className="mt-5">
            <Plus aria-hidden="true" />
            Add Repository
          </Button>
        </div>
      </div>
    );
  }

  return (
    <div className="flex h-full min-h-0 flex-col bg-[var(--color-workspace)] p-[var(--workspace-pad)]">
      {/* Deliberate Workspace Heading */}
      <header className="mb-4 flex shrink-0 flex-wrap items-end justify-between gap-3 px-0.5">
        <div className="min-w-0">
          <div className="flex items-center gap-2.5">
            <h1 className="text-[26px] leading-[34px] font-semibold tracking-[-0.025em] text-[var(--color-text)]">
              Outbox
            </h1>
          </div>
          <p className="mt-0.5 text-[13px] leading-[19px] text-[var(--color-secondary)] tabular-nums">
            {summaryText}
          </p>
        </div>

        <div className="flex items-center gap-2">
          <SearchInput
            data-search-input="true"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onClear={() => setQuery("")}
            placeholder="Filter outbox…"
            aria-label="Filter outbox items"
            wrapperClassName="w-48 sm:w-64"
            className="h-9 bg-[var(--color-surface)] border-[var(--color-border)] text-[13px]"
          />
          <Button
            variant="default"
            onClick={onRefresh}
            aria-label="Refresh outbox"
            className="h-9 px-3"
          >
            <RefreshCw className={cn("size-3.5", loading && "animate-spin")} aria-hidden="true" />
            <span className="hidden sm:inline">Refresh</span>
          </Button>
        </div>
      </header>

      {/* Main Contained Panel + Floating Contextual Inspector */}
      <div ref={contentContainerRef} className="flex min-h-0 flex-1 gap-4 overflow-hidden">
        <section
          aria-label="Delivery queue"
          className="panel-surface flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden"
        >
          {/* Inset Segmented Filter Bar */}
          <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-[var(--color-border-subtle)] px-4 py-3">
            <div
              role="tablist"
              aria-label="Outbox views"
              className="inline-flex max-w-full items-center gap-0.5 overflow-x-auto rounded-[10px] border border-[var(--color-border-subtle)] bg-[var(--color-workspace)] p-1"
            >
              {FILTER_OPTIONS.map((opt) => {
                const active = filter === opt.id;
                const count = counts[opt.id];
                return (
                  <button
                    key={opt.id}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    onClick={() => onFilterChange(opt.id)}
                    className={cn(
                      "inline-flex h-7 shrink-0 items-center gap-1.5 rounded-[7px] px-3 text-[13px] font-medium transition-[background-color,color,box-shadow] duration-[var(--duration-120)] whitespace-nowrap cursor-pointer",
                      active
                        ? "bg-[var(--color-control)] text-[var(--color-text)] shadow-[var(--surface-highlight)]"
                        : "text-[var(--color-secondary)] hover:text-[var(--color-text)]",
                    )}
                  >
                    <span>{opt.label}</span>
                    {count > 0 && (
                      <span
                        className={cn(
                          "rounded-[5px] px-1.5 py-0 text-[11px] leading-4 tabular-nums",
                          opt.id === "attention"
                            ? "bg-[color-mix(in_srgb,var(--color-warning)_18%,transparent)] text-[var(--color-warning)]"
                            : active
                              ? "bg-[color-mix(in_srgb,var(--color-brand)_22%,transparent)] text-[var(--color-accent)]"
                              : "bg-[var(--color-elevated)] text-[var(--color-secondary)]",
                        )}
                      >
                        {count}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>

            <div className="flex items-center gap-2">
              <div className="hidden md:flex items-center gap-1.5 text-[12px] text-[var(--color-secondary)] tabular-nums">
                <Inbox className="size-3.5 text-[var(--color-tertiary)]" aria-hidden="true" />
                <span>
                  {viewMode === "jobs"
                    ? `${jobCounts.active} active ${jobCounts.active === 1 ? "job" : "jobs"}`
                    : `${filteredItems.length} ${filteredItems.length === 1 ? "delivery" : "deliveries"}`}
                </span>
              </div>

              <fieldset className="inline-flex items-center rounded-[8px] border border-[var(--color-border-subtle)] bg-[var(--color-workspace)] p-0.5">
                <legend className="sr-only">Delivery view mode</legend>
                {(
                  [
                    { id: "timeline", label: "Timeline", icon: Clock },
                    { id: "calendar", label: "Calendar", icon: Calendar },
                    { id: "list", label: "List", icon: List },
                    { id: "jobs", label: "Jobs & Rules", icon: CalendarClock },
                  ] as const
                ).map(({ id, label, icon: Icon }) => (
                  <button
                    key={id}
                    type="button"
                    aria-pressed={viewMode === id}
                    onClick={() => handleViewModeChange(id)}
                    className={cn(
                      "inline-flex h-6.5 cursor-pointer items-center gap-1 rounded-[6px] px-2 text-[12px] font-medium transition-colors",
                      viewMode === id
                        ? "bg-[var(--color-control)] text-[var(--color-text)] shadow-[var(--surface-highlight)]"
                        : "text-[var(--color-secondary)] hover:text-[var(--color-text)]",
                    )}
                  >
                    <Icon className="size-3.5" aria-hidden="true" />
                    <span className="hidden sm:inline">{label}</span>
                  </button>
                ))}
              </fieldset>
            </div>
          </div>

          {/* Delivery Body: Timeline / Calendar / List / Jobs & Rules */}
          {viewMode === "jobs" && repositories.length > 0 ? (
            <div className="min-h-0 flex-1 overflow-y-auto p-4">
              <Suspense fallback={<LoadingState label="Loading delivery jobs…" rows={6} />}>
                <DeliveryJobsPanel
                  repositoryId={repositories[0].id}
                  repositories={repositories}
                  onJobsChanged={handleJobsChanged}
                />
              </Suspense>
            </div>
          ) : viewMode === "calendar" && !error && !(loading && allItems.length === 0) ? (
            <div className="min-h-0 flex-1 overflow-hidden">
              <Suspense fallback={<LoadingState label="Loading calendar…" rows={6} />}>
                <OutboxCalendarView
                  items={filteredItems}
                  reposById={repoMap}
                  selectedId={selectedId}
                  onSelect={(id) => setSelectedId(id)}
                />
              </Suspense>
            </div>
          ) : viewMode === "list" &&
            !error &&
            !(loading && allItems.length === 0) &&
            filteredItems.length > 0 ? (
            <Suspense fallback={<LoadingState label="Loading list…" rows={6} />}>
              <OutboxListView
                items={filteredItems}
                reposById={repoMap}
                selectedId={selectedId}
                onSelect={(id) => setSelectedId(id)}
              />
            </Suspense>
          ) : (
            <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3">
              {error ? (
                <ErrorState title="Could not load Outbox" message={error} onRetry={onRefresh} />
              ) : loading && allItems.length === 0 ? (
                <LoadingState label="Loading scheduled deliveries…" rows={6} />
              ) : grouped.length === 0 ? (
                query.trim() ? (
                  <EmptyState
                    icon={CalendarClock}
                    title="No matching deliveries"
                    hint="Try a different search term or clear your filter."
                    action={
                      <Button variant="default" size="sm" onClick={() => setQuery("")}>
                        Clear filter
                      </Button>
                    }
                  />
                ) : filter === "attention" ? (
                  <EmptyState
                    icon={CheckCircle2}
                    title="All clear"
                    hint="No scheduled commits are paused or failing right now."
                  />
                ) : (
                  <EmptyState
                    icon={CalendarClock}
                    title={
                      filter === "today"
                        ? "Nothing scheduled today"
                        : filter === "upcoming"
                          ? "No upcoming deliveries"
                          : "Your outbox is empty"
                    }
                    hint="Select a repository from the sidebar, review changes, create draft commits, and schedule them."
                  />
                )
              ) : (
                <div className="flex flex-col gap-5 pb-3">
                  {grouped.map((group) => (
                    <div
                      key={`${group.title}-${group.subtitle}`}
                      className={cn(
                        "grid grid-cols-1 gap-2",
                        !isCompactTimeline && "sm:grid-cols-[112px_minmax(0,1fr)] sm:gap-5",
                      )}
                    >
                      {/* Date header: left rail on wide widths, stacked header when compact/inspector open */}
                      <div
                        className={cn(
                          "flex items-baseline gap-2 px-1",
                          !isCompactTimeline && "sm:block sm:pt-2.5 sm:text-right",
                        )}
                      >
                        <div className="text-[14px] leading-5 font-semibold text-[var(--color-text)]">
                          {group.title}
                        </div>
                        <div className="text-[12px] leading-4 text-[var(--color-tertiary)]">
                          {group.subtitle}
                        </div>
                      </div>

                      {/* Vertical Timeline Spine + Rows */}
                      <ul className="relative flex flex-col gap-1.5 before:pointer-events-none before:absolute before:bottom-5 before:left-[19px] before:top-5 before:w-px before:bg-[var(--color-border-subtle)]">
                        {group.items.map((item) => {
                          const repo = repoMap.get(item.repository_id);
                          const meta = getStatusMeta(item.status);
                          const Icon = meta.icon;
                          const isSelected = selectedId === item.id;
                          const subject =
                            item.commit_message?.split("\n")[0] || item.title || "Untitled commit";
                          const timeStr = item.scheduled_time
                            ? formatShortTime(item.scheduled_time, timeFormat)
                            : "—";

                          return (
                            <li key={item.id} className="relative">
                              <button
                                type="button"
                                aria-pressed={isSelected}
                                onClick={(e) => {
                                  lastTriggerRef.current = e.currentTarget;
                                  setSelectedId((prev) => (prev === item.id ? null : item.id));
                                }}
                                onDoubleClick={() => onOpenRepo(item.repository_id)}
                                className={cn(
                                  "group relative flex min-h-[var(--size-outbox-row)] w-full items-center gap-3.5 rounded-[10px] border px-2.5 py-[var(--row-pad-y)] text-left transition-[background-color,border-color,box-shadow] duration-[var(--duration-120)] cursor-pointer",
                                  isSelected
                                    ? "border-[var(--active-nav-border)] bg-[var(--color-selected)] shadow-[var(--surface-highlight)]"
                                    : "border-transparent hover:border-[var(--color-border-subtle)] hover:bg-[var(--color-elevated)]",
                                )}
                              >
                                {/* Timeline Icon Node */}
                                <span
                                  aria-hidden="true"
                                  className={cn(
                                    "relative z-10 inline-flex size-8 shrink-0 items-center justify-center rounded-[8px] border transition-transform duration-[var(--duration-120)]",
                                    meta.nodeClass,
                                  )}
                                >
                                  <Icon className="size-4" strokeWidth={1.75} />
                                </span>

                                {/* Commit Subject & Repo Metadata */}
                                <div className="min-w-0 flex-1">
                                  <div
                                    title={subject}
                                    className="truncate text-[14px] leading-5 font-medium text-[var(--color-text)]"
                                  >
                                    {subject}
                                  </div>
                                  <div className="mt-1 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[12px] leading-4 text-[var(--color-secondary)]">
                                    {repo && (
                                      <span
                                        title={repo.path}
                                        className="truncate max-w-[180px] font-medium text-[var(--color-secondary)]"
                                      >
                                        {repo.name}
                                      </span>
                                    )}
                                    <span
                                      title={item.target_branch}
                                      className="inline-flex max-w-[160px] items-center gap-1 rounded-[5px] bg-[var(--color-workspace)] px-1.5 py-0.5 font-[family-name:var(--font-mono)] text-[11px] text-[var(--color-secondary)]"
                                    >
                                      <GitBranch className="size-2.5 shrink-0" aria-hidden="true" />
                                      <span className="truncate">{item.target_branch}</span>
                                    </span>
                                    <span className="inline-flex items-center gap-1 tabular-nums text-[var(--color-tertiary)]">
                                      <FileText className="size-3" aria-hidden="true" />
                                      {item.files.length}{" "}
                                      {item.files.length === 1 ? "file" : "files"}
                                    </span>
                                  </div>
                                </div>

                                {/* Right-aligned Time, Mode & Status */}
                                <div className="flex shrink-0 items-center gap-3 pl-2">
                                  {!isCompactTimeline && (
                                    <span className="hidden lg:inline-flex items-center">
                                      <Badge variant="default">
                                        {formatDeliveryModeLabel(item.execution_mode)}
                                      </Badge>
                                    </span>
                                  )}
                                  <span className="inline-flex w-[76px] justify-end whitespace-nowrap font-[family-name:var(--font-mono)] text-[12px] text-[var(--color-secondary)] tabular-nums">
                                    {timeStr}
                                  </span>
                                  <div className="hidden sm:flex w-[88px] justify-end">
                                    <StatusIndicator tone={meta.tone} label={meta.label} />
                                  </div>
                                </div>
                              </button>
                            </li>
                          );
                        })}
                      </ul>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </section>

        {/* Contextual Floating Inspector (desktop ≥ 1100px, only rendered when item selected) */}
        {selectedItem && isWideInspector && (
          <DeliveryInspector
            item={selectedItem}
            repo={repoMap.get(selectedItem.repository_id) ?? null}
            onClose={handleCloseInspector}
            onOpenRepo={onOpenRepo}
            className="w-[348px] xl:w-[372px] shrink-0"
          />
        )}
      </div>

      {/* Narrow-viewport Inspector Overlay (< 1100px) */}
      <Dialog
        open={selectedItem != null && !isWideInspector}
        onOpenChange={(openState) => {
          if (!openState) handleCloseInspector();
        }}
      >
        <DialogContent
          showClose={false}
          className="left-auto right-0 top-0 h-screen max-h-screen w-[min(400px,92vw)] translate-x-0 translate-y-0 rounded-none rounded-l-[var(--radius-inspector)] border-l border-[var(--color-border)] bg-transparent p-0 shadow-none"
        >
          <DialogTitle className="sr-only">Delivery details</DialogTitle>
          {selectedItem && (
            <DeliveryInspector
              item={selectedItem}
              repo={repoMap.get(selectedItem.repository_id) ?? null}
              onClose={handleCloseInspector}
              onOpenRepo={(id) => {
                setSelectedId(null);
                onOpenRepo(id);
              }}
              className="rounded-none rounded-l-[var(--radius-inspector)] border-0"
            />
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}
