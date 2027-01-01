import {
  AlertTriangle,
  ArrowUpRight,
  CalendarClock,
  Check,
  CheckCircle2,
  Copy,
  FilePen,
  FilePlus,
  FolderGit2,
  Info,
  RefreshCw,
  RotateCcw,
  ScrollText,
  Search,
  Sliders,
  Terminal,
  X,
  XCircle,
  Zap,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useAppearance } from "../design-system/themes/themeEngine";
import {
  formatExactDateTime,
  formatShortTime,
  parseLocalDateTime,
} from "../features/scheduling/scheduleUtils";
import { type ActivityEvent, api, type Repository } from "../lib/ipc";
import { cn } from "../lib/utils";
import { Badge, Button, EmptyState, ErrorState, IconButton, Input, LoadingState, Mono } from "./ui";

type MainTab = "timeline" | "logs";
type CategoryFilter = "all" | "executed" | "scheduled" | "failed" | "skipped" | "system";
type DateRangePreset = "all" | "today" | "7d" | "30d" | "custom";

const INTERNAL_EVENT_TYPES = new Set([
  "execution_started",
  "staging_started",
  "staging_completed",
  "commit_created",
  "push_started",
  "batch_started",
]);

function sanitizeDiagnostic(raw: string): string {
  return raw
    .replace(/(https?:\/\/)[^@\s/]+@/gi, "$1[REDACTED]@")
    .replace(/(authorization:\s*(?:bearer|basic)\s+)\S+/gi, "$1[REDACTED]")
    .replace(/([?&](?:token|access_token|key|password|secret)=)[^&\s]+/gi, "$1[REDACTED]");
}

interface EventMeta {
  title: string;
  icon: typeof Info;
  variant: "neutral" | "info" | "success" | "warning" | "error";
  group: Exclude<CategoryFilter, "all">;
}

function getEventMeta(event: ActivityEvent): EventMeta {
  const type = event.event_type?.toLowerCase() ?? "";
  const msg = event.message?.toLowerCase() ?? "";
  const level = event.level?.toLowerCase() ?? "";

  if (
    level === "error" ||
    type === "retry_exhausted" ||
    type.includes("failed") ||
    msg.includes("failed") ||
    msg.includes("error")
  ) {
    return { title: "Execution failed", icon: XCircle, variant: "error", group: "failed" };
  }
  if (type === "push_deferred") {
    return { title: "Push deferred", icon: CalendarClock, variant: "info", group: "scheduled" };
  }
  if (type === "push_retry") {
    return { title: "Push retried", icon: RotateCcw, variant: "warning", group: "executed" };
  }
  if (type === "push_succeeded") {
    return { title: "Push completed", icon: ArrowUpRight, variant: "success", group: "executed" };
  }
  if (type === "completed" || type.includes("executed") || type === "commit_created") {
    return { title: "Commit executed", icon: CheckCircle2, variant: "success", group: "executed" };
  }
  if (type === "missed_schedule_skipped" || type.includes("skipped")) {
    return { title: "Schedule skipped", icon: RotateCcw, variant: "warning", group: "skipped" };
  }
  if (type === "missed_schedule_paused") {
    return {
      title: "Missed schedule paused",
      icon: AlertTriangle,
      variant: "warning",
      group: "failed",
    };
  }
  if (type === "missed_schedule_redistributed" || type.includes("rescheduled")) {
    return { title: "Rescheduled", icon: RotateCcw, variant: "warning", group: "scheduled" };
  }
  if (type.includes("scheduled")) {
    return { title: "Commit scheduled", icon: CalendarClock, variant: "info", group: "scheduled" };
  }
  if (type === "manual_push_override") {
    return {
      title: "Manual push override",
      icon: AlertTriangle,
      variant: "warning",
      group: "system",
    };
  }
  if (type === "remote_verified_resolution" || type === "remote_check_present") {
    return {
      title: "Remote verified",
      icon: RotateCcw,
      variant: "success",
      group: "executed",
    };
  }
  if (type === "remote_check_unconfirmed") {
    return {
      title: "Remote check inconclusive",
      icon: AlertTriangle,
      variant: "warning",
      group: "failed",
    };
  }
  if (type === "reconciliation_completed") {
    return {
      title: "Recovery completed",
      icon: RotateCcw,
      variant: "success",
      group: "system",
    };
  }
  if (type.includes("repo_add") || msg.includes("added repository")) {
    return { title: "Repository added", icon: FolderGit2, variant: "neutral", group: "system" };
  }
  if (type.includes("draft_create")) {
    return { title: "Draft created", icon: FilePlus, variant: "neutral", group: "system" };
  }
  if (type.includes("draft_edit")) {
    return { title: "Draft updated", icon: FilePen, variant: "neutral", group: "system" };
  }
  if (type.includes("scheduler_")) {
    return { title: "Scheduler state", icon: Zap, variant: "info", group: "system" };
  }
  if (type.includes("settings")) {
    return { title: "Settings updated", icon: Sliders, variant: "neutral", group: "system" };
  }
  return { title: event.event_type || "Event", icon: Info, variant: "neutral", group: "system" };
}

function getDateHeading(epochSec: number): string {
  const dt = new Date(epochSec * 1000);
  const now = new Date();
  const startToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const startTarget = new Date(dt.getFullYear(), dt.getMonth(), dt.getDate()).getTime();
  if (startTarget === startToday) return "Today";
  if (startTarget === startToday - 86_400_000) return "Yesterday";
  return dt.toLocaleDateString([], { weekday: "short", month: "short", day: "numeric" });
}

export function ActivityView({
  repositories,
  onSelectRepo,
}: {
  repositories?: Repository[];
  onSelectRepo?: (repoId: number) => void;
} = {}) {
  const { timeFormat } = useAppearance();
  const [loadedRepos, setLoadedRepos] = useState<Repository[]>(repositories ?? []);
  useEffect(() => {
    if (repositories) {
      setLoadedRepos(repositories);
      return;
    }
    api
      .listRepositories()
      .then((list) => setLoadedRepos(list))
      .catch(() => {});
  }, [repositories]);
  const repoList = repositories ?? loadedRepos;
  const [activeTab, setActiveTab] = useState<MainTab>("timeline");
  const [events, setEvents] = useState<ActivityEvent[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState("");
  const [categoryFilter, setCategoryFilter] = useState<CategoryFilter>("all");
  const [dateRange, setDateRange] = useState<DateRangePreset>("all");
  const [customFrom, setCustomFrom] = useState("");
  const [customTo, setCustomTo] = useState("");
  const [repoFilter, setRepoFilter] = useState<string>("all");
  const [logLevel, setLogLevel] = useState<"all" | "info" | "warning" | "error">("all");
  const [inspectedId, setInspectedId] = useState<number | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [isWide, setIsWide] = useState(true);
  const [containerEl, setContainerEl] = useState<HTMLDivElement | null>(null);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const formatExactTime = useCallback(
    (epochSec: number) => formatExactDateTime(epochSec, timeFormat),
    [timeFormat],
  );

  const hasLoadedRef = useRef(false);
  const load = useCallback(() => {
    if (!hasLoadedRef.current) setLoading(true);
    setError(null);
    api
      .listActivityEvents(300)
      .then((list) => {
        hasLoadedRef.current = true;
        setEvents(list);
        setLoading(false);
      })
      .catch((e) => {
        setError(String(e));
        setLoading(false);
      });
  }, []);

  useEffect(load, [load]);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    };
  }, []);

  useEffect(() => {
    if (!containerEl || typeof ResizeObserver === "undefined") return;
    const update = () => {
      const w = containerEl.getBoundingClientRect().width;
      if (w > 0) setIsWide(w >= 920);
    };
    update();
    const ro = new ResizeObserver(update);
    ro.observe(containerEl);
    return () => ro.disconnect();
  }, [containerEl]);

  const dateBounds = useMemo((): { fromSec: number | null; toSec: number | null } => {
    const now = new Date();
    const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
    switch (dateRange) {
      case "today":
        return {
          fromSec: Math.floor(startOfToday / 1000),
          toSec: Math.floor((startOfToday + 86_400_000) / 1000),
        };
      case "7d":
        return {
          fromSec: Math.floor((startOfToday - 6 * 86_400_000) / 1000),
          toSec: null,
        };
      case "30d":
        return {
          fromSec: Math.floor((startOfToday - 29 * 86_400_000) / 1000),
          toSec: null,
        };
      case "custom": {
        const fromDt = customFrom ? parseLocalDateTime(customFrom, "00:00") : null;
        const toDt = customTo ? parseLocalDateTime(customTo, "23:59") : null;
        return {
          fromSec: fromDt ? Math.floor(fromDt.getTime() / 1000) : null,
          toSec: toDt ? Math.floor(toDt.getTime() / 1000) + 59 : null,
        };
      }
      default:
        return { fromSec: null, toSec: null };
    }
  }, [dateRange, customFrom, customTo]);

  const matchesDateRange = useCallback(
    (ts: number) => {
      if (dateBounds.fromSec != null && ts < dateBounds.fromSec) return false;
      if (dateBounds.toSec != null && ts > dateBounds.toSec) return false;
      return true;
    },
    [dateBounds],
  );

  const repoMap = useMemo(() => new Map(repoList.map((r) => [r.id, r])), [repoList]);

  const timelineEvents = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return events.filter((e) => {
      if (INTERNAL_EVENT_TYPES.has(e.event_type) && e.level !== "error") return false;
      if (!matchesDateRange(e.ts)) return false;
      const meta = getEventMeta(e);
      if (categoryFilter !== "all" && meta.group !== categoryFilter) return false;
      if (repoFilter !== "all" && String(e.repository_id ?? "") !== repoFilter) return false;
      if (!q) return true;
      const repoName = e.repository_id ? (repoMap.get(e.repository_id)?.name ?? "") : "";
      return (
        e.message.toLowerCase().includes(q) ||
        (e.commit_message?.toLowerCase().includes(q) ?? false) ||
        (e.commit_hash?.toLowerCase().includes(q) ?? false) ||
        e.event_type.toLowerCase().includes(q) ||
        repoName.toLowerCase().includes(q)
      );
    });
  }, [events, categoryFilter, repoFilter, searchQuery, repoMap, matchesDateRange]);

  const grouped = useMemo(() => {
    const map = new Map<string, ActivityEvent[]>();
    for (const e of timelineEvents) {
      const key = getDateHeading(e.ts);
      const list = map.get(key) ?? [];
      list.push(e);
      map.set(key, list);
    }
    return map;
  }, [timelineEvents]);

  const logEvents = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return events.filter((e) => {
      if (!matchesDateRange(e.ts)) return false;
      if (logLevel !== "all" && e.level.toLowerCase() !== logLevel) return false;
      if (repoFilter !== "all" && String(e.repository_id ?? "") !== repoFilter) return false;
      if (!q) return true;
      return (
        e.message.toLowerCase().includes(q) ||
        e.event_type.toLowerCase().includes(q) ||
        (e.metadata?.toLowerCase().includes(q) ?? false) ||
        (e.commit_hash?.toLowerCase().includes(q) ?? false)
      );
    });
  }, [events, logLevel, repoFilter, searchQuery, matchesDateRange]);

  const inspected = useMemo(
    () => (inspectedId == null ? null : (events.find((e) => e.id === inspectedId) ?? null)),
    [events, inspectedId],
  );

  const copyText = (value: string, key: string) => {
    navigator.clipboard?.writeText(value).catch(() => {});
    setCopiedKey(key);
    if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    copyTimerRef.current = setTimeout(() => setCopiedKey((k) => (k === key ? null : k)), 1400);
  };

  const inspectorPanel = inspected ? (
    <aside
      aria-label="Activity details"
      className={cn(
        "flex h-full min-h-0 flex-col bg-[var(--color-inspector)] text-[var(--color-text)]",
        isWide
          ? "w-[360px] shrink-0 rounded-[var(--radius-inspector)] border border-[var(--color-border)] shadow-[var(--shadow-panel)]"
          : "w-full max-w-[400px] border-l border-[var(--color-border)] shadow-[var(--shadow-inspector)]",
      )}
    >
      <div className="flex shrink-0 items-start justify-between gap-2 border-b border-[var(--color-border-subtle)] bg-[var(--color-surface)] px-4 py-3">
        <div className="min-w-0">
          <Badge variant={getEventMeta(inspected).variant}>{getEventMeta(inspected).title}</Badge>
          <p className="mt-1.5 font-[family-name:var(--font-mono)] text-[11px] text-[var(--color-tertiary)]">
            {formatExactTime(inspected.ts)}
          </p>
        </div>
        <IconButton
          label="Close activity inspector"
          size="icon-sm"
          onClick={() => setInspectedId(null)}
        >
          <X aria-hidden="true" />
        </IconButton>
      </div>

      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-4 py-3.5 text-[12px]">
        {inspected.commit_message && (
          <div>
            <span className="mb-1 block text-[11px] font-medium uppercase tracking-[0.06em] text-[var(--color-tertiary)]">
              Commit message
            </span>
            <pre className="whitespace-pre-wrap break-words rounded-[8px] border border-[var(--color-border-subtle)] bg-[var(--color-workspace)] px-3 py-2 font-[family-name:var(--font-mono)] text-[12px] text-[var(--color-text)]">
              {inspected.commit_message}
            </pre>
          </div>
        )}

        <div>
          <span className="mb-1 block text-[11px] font-medium uppercase tracking-[0.06em] text-[var(--color-tertiary)]">
            Event message
          </span>
          <p className="rounded-[8px] border border-[var(--color-border-subtle)] bg-[var(--color-workspace)] px-3 py-2 leading-relaxed text-[var(--color-text)] break-words">
            {sanitizeDiagnostic(inspected.message)}
          </p>
        </div>

        <dl className="grid grid-cols-[100px_minmax(0,1fr)] gap-y-2">
          <dt className="text-[var(--color-tertiary)]">Event type</dt>
          <dd className="truncate font-[family-name:var(--font-mono)] text-[var(--color-text)]">
            {inspected.event_type}
          </dd>
          <dt className="text-[var(--color-tertiary)]">Level</dt>
          <dd className="capitalize text-[var(--color-text)]">{inspected.level}</dd>
          {inspected.repository_id != null && (
            <>
              <dt className="text-[var(--color-tertiary)]">Repository</dt>
              <dd className="truncate text-[var(--color-text)]">
                {repoMap.get(inspected.repository_id)?.name ??
                  `Repository #${inspected.repository_id} (removed)`}
              </dd>
            </>
          )}
          {inspected.commit_hash && (
            <>
              <dt className="text-[var(--color-tertiary)]">Commit hash</dt>
              <dd className="flex items-center gap-1.5 font-[family-name:var(--font-mono)] text-[var(--color-text)]">
                <span className="truncate">{inspected.commit_hash.slice(0, 12)}</span>
                <IconButton
                  label="Copy commit hash"
                  size="icon-sm"
                  className="size-5"
                  onClick={() => copyText(inspected.commit_hash ?? "", "hash")}
                >
                  {copiedKey === "hash" ? (
                    <Check className="size-3 text-[var(--color-success)]" aria-hidden="true" />
                  ) : (
                    <Copy className="size-3" aria-hidden="true" />
                  )}
                </IconButton>
              </dd>
            </>
          )}
        </dl>

        {inspected.metadata && (
          <div>
            <span className="mb-1 block text-[11px] font-medium uppercase tracking-[0.06em] text-[var(--color-tertiary)]">
              Details
            </span>
            <pre className="max-h-48 overflow-auto whitespace-pre-wrap break-words rounded-[8px] border border-[var(--color-border-subtle)] bg-[var(--color-workspace)] px-3 py-2 font-[family-name:var(--font-mono)] text-[11px] text-[var(--color-secondary)]">
              {sanitizeDiagnostic(inspected.metadata)}
            </pre>
          </div>
        )}
      </div>

      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-t border-[var(--color-border-subtle)] bg-[var(--color-surface)] px-4 py-3">
        <Button
          variant="outline"
          size="sm"
          onClick={() =>
            copyText(
              sanitizeDiagnostic(
                `[${inspected.level.toUpperCase()}] ${inspected.event_type}\nTime: ${formatExactTime(inspected.ts)}\n${inspected.message}${inspected.metadata ? `\n\n${inspected.metadata}` : ""}`,
              ),
              "diag",
            )
          }
        >
          {copiedKey === "diag" ? (
            <>
              <Check className="size-3.5 text-[var(--color-success)]" aria-hidden="true" />
              Copied
            </>
          ) : (
            <>
              <Copy className="size-3.5" aria-hidden="true" />
              Copy details
            </>
          )}
        </Button>

        {inspected.repository_id != null &&
          repoMap.has(inspected.repository_id) &&
          onSelectRepo && (
            <Button
              variant="primary"
              size="sm"
              onClick={() => onSelectRepo(inspected.repository_id ?? 0)}
            >
              Open repo
            </Button>
          )}
      </div>
    </aside>
  ) : null;

  return (
    <div
      ref={setContainerEl}
      className="flex h-full min-h-0 flex-col bg-[var(--color-workspace)] p-[var(--workspace-pad)]"
    >
      <div className="mb-3 flex shrink-0 flex-wrap items-center justify-between gap-2 px-0.5">
        <div>
          <h1 className="text-[24px] leading-8 font-semibold tracking-[-0.02em] text-[var(--color-text)]">
            Activity
          </h1>
          <p className="text-[12px] text-[var(--color-secondary)]">
            Execution history and diagnostics (showing up to the latest 300 recorded events).
          </p>
        </div>

        <div className="flex items-center gap-2">
          <fieldset className="inline-flex rounded-[9px] border border-[var(--color-border-subtle)] bg-[var(--color-surface)] p-0.5">
            <legend className="sr-only">Activity view mode</legend>
            <button
              type="button"
              aria-pressed={activeTab === "timeline"}
              onClick={() => setActiveTab("timeline")}
              className={cn(
                "inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-[7px] px-3 text-[12px] font-medium",
                activeTab === "timeline"
                  ? "bg-[var(--color-control)] text-[var(--color-text)]"
                  : "text-[var(--color-secondary)]",
              )}
            >
              <ScrollText className="size-3.5" aria-hidden="true" />
              Timeline
            </button>
            <button
              type="button"
              aria-pressed={activeTab === "logs"}
              onClick={() => setActiveTab("logs")}
              className={cn(
                "inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-[7px] px-3 text-[12px] font-medium",
                activeTab === "logs"
                  ? "bg-[var(--color-control)] text-[var(--color-text)]"
                  : "text-[var(--color-secondary)]",
              )}
            >
              <Terminal className="size-3.5" aria-hidden="true" />
              Logs
            </button>
          </fieldset>
          <IconButton label="Refresh activity" size="icon-sm" onClick={load}>
            <RefreshCw className="size-3.5" aria-hidden="true" />
          </IconButton>
        </div>
      </div>

      <div className="flex min-h-0 flex-1 gap-3 overflow-hidden">
        <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-[var(--radius-panel)] border border-[var(--color-border-subtle)] bg-[var(--color-panel)] shadow-[var(--shadow-panel)]">
          {/* Filter Bar */}
          <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-[var(--color-border-subtle)] bg-[var(--color-surface)] px-4 py-2.5">
            <div className="flex flex-wrap items-center gap-1">
              {activeTab === "timeline"
                ? (
                    [
                      { id: "all", label: "All" },
                      { id: "executed", label: "Executed" },
                      { id: "scheduled", label: "Scheduled" },
                      { id: "failed", label: "Failed" },
                      { id: "skipped", label: "Skipped" },
                      { id: "system", label: "System" },
                    ] as const
                  ).map((cat) => (
                    <button
                      key={cat.id}
                      type="button"
                      aria-pressed={categoryFilter === cat.id}
                      onClick={() => setCategoryFilter(cat.id)}
                      className={cn(
                        "cursor-pointer rounded-[7px] px-2.5 py-1 text-[12px] font-medium",
                        categoryFilter === cat.id
                          ? "bg-[var(--color-control)] text-[var(--color-text)]"
                          : "text-[var(--color-secondary)] hover:bg-[var(--color-hover)]",
                      )}
                    >
                      {cat.label}
                    </button>
                  ))
                : (["all", "info", "warning", "error"] as const).map((lvl) => (
                    <button
                      key={lvl}
                      type="button"
                      aria-pressed={logLevel === lvl}
                      onClick={() => setLogLevel(lvl)}
                      className={cn(
                        "cursor-pointer rounded-[7px] px-2.5 py-1 text-[12px] font-medium capitalize",
                        logLevel === lvl
                          ? "bg-[var(--color-control)] text-[var(--color-text)]"
                          : "text-[var(--color-secondary)] hover:bg-[var(--color-hover)]",
                      )}
                    >
                      {lvl}
                    </button>
                  ))}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <select
                aria-label="Filter by date range"
                value={dateRange}
                onChange={(e) => setDateRange(e.target.value as DateRangePreset)}
                className="h-8 rounded-[7px] border border-[var(--color-border)] bg-[var(--color-panel)] px-2 text-[12px] text-[var(--color-text)] outline-none"
              >
                <option value="all">All loaded dates</option>
                <option value="today">Today</option>
                <option value="7d">Last 7 days</option>
                <option value="30d">Last 30 days</option>
                <option value="custom">Custom range…</option>
              </select>
              {dateRange === "custom" && (
                <div className="flex items-center gap-1.5">
                  <Input
                    type="date"
                    value={customFrom}
                    onChange={(e) => setCustomFrom(e.target.value)}
                    aria-label="Filter from date"
                    className="h-8 w-[132px] px-2 text-[11px]"
                  />
                  <span className="text-[11px] text-[var(--color-tertiary)]">to</span>
                  <Input
                    type="date"
                    value={customTo}
                    onChange={(e) => setCustomTo(e.target.value)}
                    aria-label="Filter to date"
                    className="h-8 w-[132px] px-2 text-[11px]"
                  />
                </div>
              )}
              {repoList.length > 0 && (
                <select
                  aria-label="Filter by repository"
                  value={repoFilter}
                  onChange={(e) => setRepoFilter(e.target.value)}
                  className="h-8 rounded-[7px] border border-[var(--color-border)] bg-[var(--color-panel)] px-2 text-[12px] text-[var(--color-text)] outline-none"
                >
                  <option value="all">All repositories</option>
                  {repoList.map((r) => (
                    <option key={r.id} value={String(r.id)}>
                      {r.name}
                    </option>
                  ))}
                </select>
              )}
              <div className="relative w-52">
                <Search
                  className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-[var(--color-tertiary)]"
                  aria-hidden="true"
                />
                <Input
                  data-search-input="true"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Search message or hash…"
                  aria-label="Search activity"
                  className="h-8 pl-8 text-[12px]"
                />
              </div>
            </div>
          </div>

          {/* Content */}
          <div className="min-h-0 flex-1 overflow-y-auto">
            {loading && events.length === 0 ? (
              <LoadingState label="Loading activity…" rows={6} />
            ) : error ? (
              <ErrorState title="Unable to load activity" message={error} onRetry={load} />
            ) : activeTab === "timeline" ? (
              timelineEvents.length === 0 ? (
                <EmptyState
                  icon={ScrollText}
                  title={events.length === 0 ? "No activity yet" : "No matching events"}
                  hint={
                    events.length === 0
                      ? "Scheduled commits, executions, and recovery events will appear here."
                      : "Try adjusting your search or filter criteria."
                  }
                />
              ) : (
                [...grouped.entries()].map(([day, list]) => (
                  <section key={day} aria-label={day}>
                    <div className="sticky top-0 z-10 border-b border-[var(--color-border-subtle)] bg-[var(--color-workspace)] px-4 py-1.5 text-[11px] font-medium uppercase tracking-[0.06em] text-[var(--color-tertiary)]">
                      {day}
                    </div>
                    <ul className="divide-y divide-[var(--color-border-subtle)]">
                      {list.map((ev) => {
                        const meta = getEventMeta(ev);
                        const Icon = meta.icon;
                        const active = inspectedId === ev.id;
                        const repoName = ev.repository_id
                          ? (repoMap.get(ev.repository_id)?.name ?? `Repo #${ev.repository_id}`)
                          : null;
                        return (
                          <li key={ev.id}>
                            <button
                              type="button"
                              onClick={() => setInspectedId(ev.id)}
                              className={cn(
                                "flex w-full cursor-pointer items-start gap-3 px-4 py-2.5 text-left transition-colors",
                                active
                                  ? "bg-[var(--color-selected)]"
                                  : "hover:bg-[var(--color-hover)]",
                              )}
                            >
                              <Icon
                                className={cn(
                                  "mt-0.5 size-4 shrink-0",
                                  meta.variant === "success"
                                    ? "text-[var(--color-success)]"
                                    : meta.variant === "error"
                                      ? "text-[var(--color-error)]"
                                      : meta.variant === "warning"
                                        ? "text-[var(--color-warning)]"
                                        : meta.variant === "info"
                                          ? "text-[var(--color-info)]"
                                          : "text-[var(--color-tertiary)]",
                                )}
                                aria-hidden="true"
                              />
                              <div className="min-w-0 flex-1">
                                <div className="flex flex-wrap items-center gap-2">
                                  <span className="text-[13px] font-medium text-[var(--color-text)]">
                                    {meta.title}
                                  </span>
                                  {repoName && (
                                    <Badge variant="neutral" className="text-[10px]">
                                      {repoName}
                                    </Badge>
                                  )}
                                  {ev.commit_hash && (
                                    <Mono className="text-[11px] text-[var(--color-tertiary)]">
                                      {ev.commit_hash.slice(0, 8)}
                                    </Mono>
                                  )}
                                </div>
                                <p className="mt-0.5 line-clamp-1 text-[12px] text-[var(--color-secondary)]">
                                  {ev.commit_message?.split("\n")[0] ||
                                    sanitizeDiagnostic(ev.message)}
                                </p>
                              </div>
                              <span className="shrink-0 font-[family-name:var(--font-mono)] text-[11px] text-[var(--color-tertiary)] tabular-nums">
                                {formatShortTime(ev.ts, timeFormat)}
                              </span>
                            </button>
                          </li>
                        );
                      })}
                    </ul>
                  </section>
                ))
              )
            ) : logEvents.length === 0 ? (
              <EmptyState icon={Terminal} title="No matching log entries" />
            ) : (
              <div className="divide-y divide-[var(--color-border-subtle)] font-[family-name:var(--font-mono)] text-[11px]">
                {logEvents.map((ev) => (
                  <button
                    key={ev.id}
                    type="button"
                    onClick={() => setInspectedId(ev.id)}
                    className={cn(
                      "flex w-full cursor-pointer items-start gap-3 px-4 py-1.5 text-left hover:bg-[var(--color-hover)]",
                      inspectedId === ev.id && "bg-[var(--color-selected)]",
                    )}
                  >
                    <span className="shrink-0 text-[var(--color-tertiary)] tabular-nums">
                      {formatExactTime(ev.ts)}
                    </span>
                    <span
                      className={cn(
                        "w-12 shrink-0 uppercase font-semibold",
                        ev.level === "error"
                          ? "text-[var(--color-error)]"
                          : ev.level === "warning"
                            ? "text-[var(--color-warning)]"
                            : "text-[var(--color-info)]",
                      )}
                    >
                      {ev.level}
                    </span>
                    <span className="min-w-0 flex-1 truncate text-[var(--color-text)]">
                      [{ev.event_type}] {sanitizeDiagnostic(ev.message)}
                    </span>
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>

        {inspected && isWide && inspectorPanel}
      </div>

      {inspected && !isWide && (
        <div className="fixed inset-0 z-40 flex justify-end bg-black/45 animate-overlayFade">
          <button
            type="button"
            aria-label="Close inspector backdrop"
            className="h-full flex-1 cursor-default border-0 bg-transparent"
            onClick={() => setInspectedId(null)}
          />
          <div className="flex h-full animate-drawerRightEnter">{inspectorPanel}</div>
        </div>
      )}
    </div>
  );
}
