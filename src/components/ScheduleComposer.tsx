import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  CalendarClock,
  Clock,
  GitBranch,
  Globe,
  Loader2,
  RefreshCw,
  RotateCcw,
  Shuffle,
  X,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useAppearance } from "../design-system/themes/themeEngine";
import { DirtyConfirmDialog } from "../features/composer/CommitMessageEditor";
import {
  computeDefaultScheduleAnchor,
  type Distribution,
  describeDeliveryMode,
  formatDateTime,
  formatDeliveryModeLabel,
  formatDuration,
  formatLocalDateKey,
  formatLocalTimeInput,
  formatShortDate,
  formatShortTime,
  getConveniencePresets,
  getDefaultMultiDayStartDate,
  getLocalTimezoneLabel,
  type ScheduleMode,
  seededOrder,
  toEpochSeconds,
  validateSchedulePreviewResponse,
} from "../features/scheduling/scheduleUtils";
import { api, type QueueItem, type RemoteInfo, type ScheduleAssignment } from "../lib/ipc";
import { sanitizeDisplayText } from "../lib/sanitizeDisplay";
import { cn } from "../lib/utils";
import { Badge, Button, IconButton, Input } from "./ui";

interface DayConfig {
  date: string;
  windowStart: string;
  windowEnd: string;
  count: number;
}

type LayoutTier = "narrow" | "medium" | "wide";

export function ScheduleComposer({
  open,
  exiting = false,
  drafts,
  repositoryId,
  onClose,
  onConfirm,
  onOpenSettings,
  onDeliveryWorkflowDone,
}: {
  open: boolean;
  exiting?: boolean;
  drafts: QueueItem[];
  repositoryId?: number;
  onClose: () => void;
  onConfirm: (assignments: ScheduleAssignment[]) => Promise<void>;
  onOpenSettings?: () => void;
  onDeliveryWorkflowDone?: () => void;
}) {
  const { timeFormat } = useAppearance();
  const initialReschedTime =
    drafts.length === 1 &&
    typeof drafts[0]?.scheduled_time === "number" &&
    drafts[0].scheduled_time > 0
      ? new Date(drafts[0].scheduled_time * 1000)
      : null;

  const initialAnchor = useMemo(() => computeDefaultScheduleAnchor(), []);

  const [orderedDrafts, setOrderedDrafts] = useState<QueueItem[]>(drafts);
  const draftsIdentityKey = open
    ? drafts.map((d) => `${d.id}:${d.scheduled_time ?? ""}`).join(",")
    : "";
  const [syncedKey, setSyncedKey] = useState<string>(draftsIdentityKey);

  // Sync orderedDrafts synchronously during render when opening or receiving a new draft selection,
  // preventing a first-frame crash where orderedDrafts[0] is undefined before useEffect fires.
  if (open && draftsIdentityKey !== syncedKey) {
    setSyncedKey(draftsIdentityKey);
    setOrderedDrafts(drafts);
  } else if (!open && syncedKey !== "") {
    setSyncedKey("");
  }

  const [mode, setMode] = useState<ScheduleMode>(() =>
    initialReschedTime ? "exact" : drafts.length === 1 ? "exact" : "window",
  );
  const [distribution, setDistribution] = useState<Distribution>("even");
  const [shuffled, setShuffled] = useState(false);

  const [exactDate, setExactDate] = useState(() =>
    formatLocalDateKey(initialReschedTime ?? new Date()),
  );
  const [exactTime, setExactTime] = useState(() =>
    initialReschedTime ? formatLocalTimeInput(initialReschedTime) : initialAnchor.defaultStart,
  );
  const [windowDate, setWindowDate] = useState(() => initialAnchor.defaultDate);
  const [windowStart, setWindowStart] = useState(() => initialAnchor.defaultStart);
  const [windowEnd, setWindowEnd] = useState(() => initialAnchor.defaultEnd);
  const [intervalDate, setIntervalDate] = useState(() => initialAnchor.defaultDate);
  const [intervalStart, setIntervalStart] = useState(() => initialAnchor.defaultStart);
  const [intervalMinutes, setIntervalMinutes] = useState(5);
  const [dayStartDate, setDayStartDate] = useState(() => initialAnchor.multiDayStart);
  const [dayCount, setDayCount] = useState(3);
  const [days, setDays] = useState<DayConfig[]>([]);
  const [seed, setSeed] = useState(4217);

  const [executionMode, setExecutionMode] = useState<string>("commit_only");
  const [deliveryOp, setDeliveryOp] = useState<"default" | "independent" | "batch_push_at_end">(
    "default",
  );
  const [remotes, setRemotes] = useState<RemoteInfo[]>([]);
  const [pushRemote, setPushRemote] = useState("origin");
  const [pushTimeOffsetMins, setPushTimeOffsetMins] = useState(30);
  const [narrowPane, setNarrowPane] = useState<"drafts" | "config" | "preview">("config");
  const [layoutTier, setLayoutTier] = useState<LayoutTier>(() => {
    if (typeof window === "undefined") return "wide";
    if (window.innerWidth < 780) return "narrow";
    if (window.innerWidth < 1040) return "medium";
    return "wide";
  });
  const [dirty, setDirty] = useState(false);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const pendingSettingsRef = useRef(false);

  const [preview, setPreview] = useState<ScheduleAssignment[]>([]);
  const [previewSignature, setPreviewSignature] = useState<string>("");
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);

  const reqIdRef = useRef(0);
  const savingRef = useRef(false);
  const [panelEl, setPanelEl] = useState<HTMLElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const now = new Date();
    const anchor = computeDefaultScheduleAnchor(now);
    const existingTime = drafts[0]?.scheduled_time;
    const isResched = drafts.length === 1 && typeof existingTime === "number" && existingTime > 0;

    setOrderedDrafts(drafts);
    setShuffled(false);
    setDirty(false);
    setConfirmDiscard(false);
    setSaveError(null);
    setPreviewError(null);
    setSaving(false);
    setNarrowPane("config");
    savingRef.current = false;

    if (isResched && existingTime) {
      const d = new Date(existingTime * 1000);
      const dStr = formatLocalDateKey(d);
      const tStr = formatLocalTimeInput(d);
      setMode("exact");
      setExactDate(dStr);
      setExactTime(tStr);
      setWindowDate(dStr);
      setIntervalDate(dStr);
      setDayStartDate(dStr);
    } else {
      setMode(drafts.length <= 1 ? "exact" : "window");
      setExactDate(anchor.defaultDate);
      setExactTime(anchor.defaultStart);
      setWindowDate(anchor.defaultDate);
      setWindowStart(anchor.defaultStart);
      setWindowEnd(anchor.defaultEnd);
      setIntervalDate(anchor.defaultDate);
      setIntervalStart(anchor.defaultStart);
      setDayStartDate(getDefaultMultiDayStartDate(now));
    }

    setDayCount(3);
    setDistribution("even");
    setSeed(Math.floor(Math.random() * 100000) + 1);

    api
      .getExecutionMode()
      .then((m) => setExecutionMode(m || "commit_only"))
      .catch(() => {});
    if (repositoryId) {
      api
        .listRemotes(repositoryId)
        .then((rs) => {
          setRemotes(rs);
          if (rs[0]) setPushRemote(rs[0].name);
        })
        .catch(() => setRemotes([]));
    }
    setDeliveryOp("default");
    setPushTimeOffsetMins(30);
  }, [open, drafts, repositoryId]);

  // Callback ref ensures ResizeObserver attaches immediately when the dialog mounts.
  useEffect(() => {
    if (!panelEl) return;
    const update = () => {
      const w = panelEl.getBoundingClientRect().width || window.innerWidth;
      if (w < 780) setLayoutTier("narrow");
      else if (w < 1040) setLayoutTier("medium");
      else setLayoutTier("wide");
    };
    update();
    if (typeof ResizeObserver === "undefined") {
      window.addEventListener("resize", update);
      return () => window.removeEventListener("resize", update);
    }
    const ro = new ResizeObserver(update);
    ro.observe(panelEl);
    window.addEventListener("resize", update);
    return () => {
      ro.disconnect();
      window.removeEventListener("resize", update);
    };
  }, [panelEl]);

  const n = orderedDrafts.length;

  useEffect(() => {
    if (!open || mode !== "multiday" || n === 0) return;
    const [y, m, d] = dayStartDate.split("-").map(Number);
    if (!y || !m || !d) return;
    const safeDays = Math.max(1, Math.min(30, dayCount));
    const basePerDay = Math.floor(n / safeDays);
    const remainder = n % safeDays;
    const next: DayConfig[] = [];
    for (let i = 0; i < safeDays; i++) {
      const dt = new Date(y, m - 1, d + i);
      next.push({
        date: formatLocalDateKey(dt),
        windowStart: "09:00",
        windowEnd: "17:00",
        count: basePerDay + (i < remainder ? 1 : 0),
      });
    }
    setDays(next);
  }, [open, mode, dayStartDate, dayCount, n]);

  const timezoneLabel = useMemo(() => getLocalTimezoneLabel(), []);
  const presets = useMemo(() => getConveniencePresets(), []);

  const currentSignature = useMemo(
    () =>
      JSON.stringify({
        ids: orderedDrafts.map((d) => d.id),
        mode,
        distribution,
        exactDate,
        exactTime,
        windowDate,
        windowStart,
        windowEnd,
        intervalDate,
        intervalStart,
        intervalMinutes,
        days,
        seed,
      }),
    [
      orderedDrafts,
      mode,
      distribution,
      exactDate,
      exactTime,
      windowDate,
      windowStart,
      windowEnd,
      intervalDate,
      intervalStart,
      intervalMinutes,
      days,
      seed,
    ],
  );

  // Authoritative live preview via Rust api.computeSchedule
  useEffect(() => {
    if (!open) return;
    if (n === 0) {
      setPreview([]);
      setPreviewSignature("");
      setPreviewError("No drafts remain in this scheduling session.");
      setPreviewLoading(false);
      return;
    }

    const reqId = ++reqIdRef.current;
    const sig = currentSignature;
    let cancelled = false;

    const run = async () => {
      setPreviewLoading(true);
      setPreviewError(null);
      try {
        const exactBase = toEpochSeconds(exactDate, exactTime);
        const winStart = toEpochSeconds(windowDate, windowStart);
        const winEnd = toEpochSeconds(windowDate, windowEnd);
        const intStart = toEpochSeconds(intervalDate, intervalStart);

        if (mode === "exact" && exactBase == null) {
          throw new Error("Enter a valid date and time.");
        }
        if (mode === "window" && (winStart == null || winEnd == null || winEnd <= winStart)) {
          throw new Error("Window end time must be after start time.");
        }
        if (mode === "interval" && (intStart == null || intervalMinutes < 1)) {
          throw new Error("Interval must be at least 1 minute.");
        }

        let daysInput: {
          day_start: number;
          window_start_offset: number;
          window_end_offset: number;
          item_count: number;
        }[] = [];

        if (mode === "multiday") {
          if (days.length === 0) {
            // Wait until the multi-day configuration array initializes cleanly.
            setPreview([]);
            setPreviewSignature("");
            setPreviewLoading(true);
            return;
          }
          daysInput = days.map((d) => {
            const startEpoch = toEpochSeconds(d.date, "00:00");
            if (startEpoch == null) throw new Error(`Invalid date: ${d.date}`);
            const [sh, sm] = d.windowStart.split(":").map(Number);
            const [eh, em] = d.windowEnd.split(":").map(Number);
            if (eh * 60 + em <= sh * 60 + sm) {
              throw new Error(`Day ${d.date}: end time must be after start time.`);
            }
            return {
              day_start: startEpoch,
              window_start_offset: sh * 3600 + sm * 60,
              window_end_offset: eh * 3600 + em * 60,
              item_count: d.count,
            };
          });

          const totalMultiday = daysInput.reduce((sum, d) => sum + d.item_count, 0);
          if (totalMultiday !== n) {
            throw new Error(
              `Daily allocations sum to ${totalMultiday}, but ${n} drafts are selected.`,
            );
          }
        }

        const exactTimes =
          exactBase != null ? Array.from({ length: n }, (_, i) => exactBase + i * 60) : [];

        const intervalSec = Math.max(1, intervalMinutes) * 60;
        const res = await api.computeSchedule({
          mode,
          distribution,
          item_count: n,
          exact_times: exactTimes,
          window_start: winStart ?? 0,
          window_end: winEnd ?? 0,
          interval_start: intStart ?? 0,
          interval_seconds: intervalSec,
          days: daysInput,
          min_gap_seconds: 60,
          seed,
        });

        if (cancelled || reqIdRef.current !== reqId) return;
        const validated = validateSchedulePreviewResponse({
          mode,
          itemCount: n,
          orderedIds: orderedDrafts.map((d) => d.id),
          response: res,
          windowStart: winStart,
          windowEnd: winEnd,
          intervalStart: intStart,
          intervalSeconds: intervalSec,
          days: daysInput,
        });
        setPreview(validated.assignments);
        setPreviewSignature(sig);
        setPreviewLoading(false);
      } catch (e) {
        if (cancelled || reqIdRef.current !== reqId) return;
        setPreview([]);
        setPreviewSignature("");
        setPreviewError(e instanceof Error ? e.message : String(e));
        setPreviewLoading(false);
      }
    };

    void run();
    return () => {
      cancelled = true;
    };
  }, [
    open,
    n,
    orderedDrafts,
    currentSignature,
    mode,
    distribution,
    exactDate,
    exactTime,
    windowDate,
    windowStart,
    windowEnd,
    intervalDate,
    intervalStart,
    intervalMinutes,
    days,
    seed,
  ]);

  const nowSec = Math.floor(Date.now() / 1000);
  const pastCount = useMemo(
    () => preview.filter((p) => p.scheduled_time < nowSec - 60).length,
    [preview, nowSec],
  );

  const isSingle = drafts.length === 1;
  const isReschedule = isSingle && typeof drafts[0]?.scheduled_time === "number";

  const summary = useMemo(() => {
    if (preview.length === 0) return null;
    const commitTimes = preview.map((p) => p.scheduled_time).sort((a, b) => a - b);
    const hasPush = deliveryOp !== "default";
    const pushTs = hasPush
      ? commitTimes[commitTimes.length - 1] + Math.max(0, pushTimeOffsetMins) * 60
      : null;
    const allTimes = pushTs != null ? [...commitTimes, pushTs] : commitTimes;
    const first = allTimes[0];
    const last = allTimes[allTimes.length - 1];
    const dayKeys = new Set(allTimes.map((t) => formatLocalDateKey(new Date(t * 1000))));
    return {
      first,
      last,
      duration: Math.max(0, last - first),
      dayCount: dayKeys.size,
      commitCount: preview.length,
      hasPush,
      pushTs,
    };
  }, [preview, deliveryOp, pushTimeOffsetMins]);

  const isPreviewFresh = previewSignature === currentSignature;
  const canConfirm =
    !previewLoading && !previewError && isPreviewFresh && preview.length === n && n > 0 && !saving;

  const requestClose = useCallback(() => {
    if (savingRef.current) return;
    if (dirty) {
      pendingSettingsRef.current = false;
      setConfirmDiscard(true);
      return;
    }
    onClose();
  }, [dirty, onClose]);

  const requestOpenSettings = useCallback(() => {
    if (!onOpenSettings || savingRef.current) return;
    if (dirty) {
      pendingSettingsRef.current = true;
      setConfirmDiscard(true);
      return;
    }
    onOpenSettings();
  }, [dirty, onOpenSettings]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !confirmDiscard) {
        e.stopPropagation();
        requestClose();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, confirmDiscard, requestClose]);

  const handleConfirm = async () => {
    if (!canConfirm || savingRef.current || previewSignature !== currentSignature) return;
    savingRef.current = true;
    setSaving(true);
    setSaveError(null);
    try {
      const effectiveRepoId = repositoryId ?? orderedDrafts[0]?.repository_id;
      const lastCommitTs = Math.max(...preview.map((a) => a.scheduled_time));
      const pushTs = lastCommitTs + Math.max(0, pushTimeOffsetMins) * 60;

      if (deliveryOp === "independent" && effectiveRepoId && preview.length === 1) {
        const first = orderedDrafts[0];
        await api.scheduleCommitAndPushIndependent({
          repository_id: effectiveRepoId,
          queue_item_id: first.id,
          target_branch: first.target_branch,
          remote_name: pushRemote,
          commit_time: preview[0].scheduled_time,
          push_time: pushTs,
        });
        onDeliveryWorkflowDone?.();
      } else if (deliveryOp === "batch_push_at_end" && effectiveRepoId && preview.length >= 1) {
        await api.scheduleBatchCommitAndPushAtEnd({
          repository_id: effectiveRepoId,
          items: preview.map((a) => ({
            queue_item_id: a.item_id,
            target_branch: draftLookup.get(a.item_id)?.target_branch ?? "main",
            scheduled_time: a.scheduled_time,
          })),
          remote_name: pushRemote,
          push_time: pushTs,
        });
        onDeliveryWorkflowDone?.();
      } else {
        await onConfirm(preview);
      }
      setDirty(false);
      setConfirmDiscard(false);
    } catch (e) {
      setSaveError(String(e));
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };

  const moveDraft = (fromIdx: number, toIdx: number) => {
    if (toIdx < 0 || toIdx >= orderedDrafts.length) return;
    setOrderedDrafts((prev) => {
      const next = [...prev];
      const [moved] = next.splice(fromIdx, 1);
      next.splice(toIdx, 0, moved);
      return next;
    });
    setDirty(true);
  };

  const applyShuffle = () => {
    const nextSeed = Math.floor(Math.random() * 100000) + 1;
    const perm = seededOrder(orderedDrafts.length, nextSeed);
    setOrderedDrafts((prev) => perm.map((idx) => prev[idx]));
    setShuffled(true);
    setDirty(true);
  };

  const resetOrder = () => {
    setOrderedDrafts(drafts);
    setShuffled(false);
    setDirty(true);
  };

  if (!open && !exiting) return null;

  // Actionable local empty state if opened with no valid drafts (never crashes or hides silently).
  if (drafts.length === 0) {
    return (
      <div
        className={cn(
          "fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-4",
          exiting ? "pointer-events-none animate-overlayExit" : "animate-overlayFade",
        )}
      >
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Schedule draft unavailable"
          className={cn(
            "w-full max-w-md rounded-[var(--radius-dialog)] border border-[var(--color-border)] bg-[var(--color-panel)] p-5 text-[var(--color-text)] shadow-[var(--shadow-inspector)]",
            exiting ? "animate-dialogExit" : "animate-dialogEnter",
          )}
        >
          <div className="flex items-start gap-2.5">
            <AlertTriangle
              className="mt-0.5 size-4 shrink-0 text-[var(--color-warning)]"
              aria-hidden="true"
            />
            <div className="min-w-0 flex-1">
              <h2 className="text-[15px] font-semibold">No draft selected</h2>
              <p className="mt-1 text-[12px] leading-relaxed text-[var(--color-secondary)]">
                The selected draft is no longer available. Return to Drafts &amp; Queue and select a
                draft to schedule.
              </p>
            </div>
          </div>
          <div className="mt-4 flex justify-end">
            <Button variant="primary" size="sm" onClick={onClose}>
              Return to drafts
            </Button>
          </div>
        </div>
      </div>
    );
  }

  const draftLookup = new Map(orderedDrafts.map((d) => [d.id, d]));
  const isNarrow = layoutTier === "narrow";
  const isMedium = layoutTier === "medium";

  const configSection = (
    <div className="space-y-4">
      {/* Mode Selector */}
      <div>
        <span className="mb-1.5 block text-[11px] font-medium uppercase tracking-[0.06em] text-[var(--color-tertiary)]">
          Scheduling mode
        </span>
        <fieldset className="grid grid-cols-2 gap-1 rounded-[9px] border border-[var(--color-border-subtle)] bg-[var(--color-workspace)] p-1 sm:grid-cols-4">
          <legend className="sr-only">Scheduling mode</legend>
          {(
            [
              { id: "exact", label: "Exact" },
              { id: "interval", label: "Interval" },
              { id: "window", label: "Window" },
              { id: "multiday", label: "Multi-day" },
            ] as const
          ).map((m) => (
            <button
              key={m.id}
              type="button"
              aria-pressed={mode === m.id}
              onClick={() => {
                setMode(m.id);
                setDirty(true);
              }}
              className={cn(
                "cursor-pointer rounded-[6px] px-2.5 py-1.5 text-[12px] font-medium transition-colors",
                mode === m.id
                  ? "bg-[var(--color-control)] text-[var(--color-text)] shadow-[var(--surface-highlight)]"
                  : "text-[var(--color-secondary)] hover:text-[var(--color-text)]",
              )}
            >
              {m.label}
            </button>
          ))}
        </fieldset>
      </div>

      {/* Mode-specific fields */}
      {mode === "exact" && (
        <div className="space-y-3">
          <div className="grid grid-cols-2 gap-2.5">
            <div>
              <label
                htmlFor="sched-exact-date"
                className="mb-1 block text-[12px] font-medium text-[var(--color-secondary)]"
              >
                Date
              </label>
              <Input
                id="sched-exact-date"
                type="date"
                value={exactDate}
                onChange={(e) => {
                  setExactDate(e.target.value);
                  setDirty(true);
                }}
              />
            </div>
            <div>
              <label
                htmlFor="sched-exact-time"
                className="mb-1 block text-[12px] font-medium text-[var(--color-secondary)]"
              >
                Time
              </label>
              <Input
                id="sched-exact-time"
                type="time"
                value={exactTime}
                onChange={(e) => {
                  setExactTime(e.target.value);
                  setDirty(true);
                }}
              />
            </div>
          </div>

          <div className="flex flex-wrap gap-1.5">
            {presets.map((p) => (
              <button
                key={p.id}
                type="button"
                onClick={() => {
                  setExactDate(p.dateStr);
                  setExactTime(p.timeStr);
                  setDirty(true);
                }}
                className="cursor-pointer rounded-[7px] border border-[var(--color-border-subtle)] bg-[var(--color-surface)] px-2.5 py-1 text-[11px] text-[var(--color-secondary)] hover:bg-[var(--color-hover)] hover:text-[var(--color-text)]"
                title={formatDateTime(p.epoch, timeFormat)}
              >
                {p.label} · {formatShortTime(p.epoch, timeFormat)}
              </button>
            ))}
          </div>
        </div>
      )}

      {mode === "interval" && (
        <div className="grid grid-cols-3 gap-2.5">
          <div>
            <label
              htmlFor="sched-int-date"
              className="mb-1 block text-[12px] font-medium text-[var(--color-secondary)]"
            >
              Start date
            </label>
            <Input
              id="sched-int-date"
              type="date"
              value={intervalDate}
              onChange={(e) => {
                setIntervalDate(e.target.value);
                setDirty(true);
              }}
            />
          </div>
          <div>
            <label
              htmlFor="sched-int-time"
              className="mb-1 block text-[12px] font-medium text-[var(--color-secondary)]"
            >
              Start time
            </label>
            <Input
              id="sched-int-time"
              type="time"
              value={intervalStart}
              onChange={(e) => {
                setIntervalStart(e.target.value);
                setDirty(true);
              }}
            />
          </div>
          <div>
            <label
              htmlFor="sched-int-min"
              className="mb-1 block text-[12px] font-medium text-[var(--color-secondary)]"
            >
              Every (min)
            </label>
            <Input
              id="sched-int-min"
              type="number"
              min={1}
              max={1440}
              value={intervalMinutes}
              onChange={(e) => {
                setIntervalMinutes(Math.max(1, Number(e.target.value) || 1));
                setDirty(true);
              }}
            />
          </div>
        </div>
      )}

      {mode === "window" && (
        <div className="grid grid-cols-3 gap-2.5">
          <div>
            <label
              htmlFor="sched-win-date"
              className="mb-1 block text-[12px] font-medium text-[var(--color-secondary)]"
            >
              Date
            </label>
            <Input
              id="sched-win-date"
              type="date"
              value={windowDate}
              onChange={(e) => {
                setWindowDate(e.target.value);
                setDirty(true);
              }}
            />
          </div>
          <div>
            <label
              htmlFor="sched-win-start"
              className="mb-1 block text-[12px] font-medium text-[var(--color-secondary)]"
            >
              From
            </label>
            <Input
              id="sched-win-start"
              type="time"
              value={windowStart}
              onChange={(e) => {
                setWindowStart(e.target.value);
                setDirty(true);
              }}
            />
          </div>
          <div>
            <label
              htmlFor="sched-win-end"
              className="mb-1 block text-[12px] font-medium text-[var(--color-secondary)]"
            >
              Until
            </label>
            <Input
              id="sched-win-end"
              type="time"
              value={windowEnd}
              onChange={(e) => {
                setWindowEnd(e.target.value);
                setDirty(true);
              }}
            />
          </div>
        </div>
      )}

      {mode === "multiday" && (
        <div className="space-y-3">
          <div className="grid grid-cols-2 gap-2.5">
            <div>
              <label
                htmlFor="sched-md-start"
                className="mb-1 block text-[12px] font-medium text-[var(--color-secondary)]"
              >
                Start date
              </label>
              <Input
                id="sched-md-start"
                type="date"
                value={dayStartDate}
                onChange={(e) => {
                  setDayStartDate(e.target.value);
                  setDirty(true);
                }}
              />
            </div>
            <div>
              <label
                htmlFor="sched-md-days"
                className="mb-1 block text-[12px] font-medium text-[var(--color-secondary)]"
              >
                Number of days
              </label>
              <Input
                id="sched-md-days"
                type="number"
                min={1}
                max={30}
                value={dayCount}
                onChange={(e) => {
                  setDayCount(Math.max(1, Math.min(30, Number(e.target.value) || 1)));
                  setDirty(true);
                }}
              />
            </div>
          </div>

          <div className="max-h-48 overflow-y-auto rounded-[9px] border border-[var(--color-border-subtle)] bg-[var(--color-workspace)] p-2">
            <div className="mb-1.5 grid grid-cols-[104px_1fr_1fr_58px] gap-1.5 px-0.5 text-[10px] font-medium uppercase tracking-[0.05em] text-[var(--color-tertiary)]">
              <span>Date</span>
              <span>Start time</span>
              <span>End time</span>
              <span>Drafts</span>
            </div>
            <div className="space-y-1.5">
              {days.map((d, i) => (
                <div
                  key={d.date}
                  className="grid grid-cols-[104px_1fr_1fr_58px] items-center gap-1.5 text-[11px]"
                >
                  <span className="font-[family-name:var(--font-mono)] text-[var(--color-secondary)]">
                    {d.date}
                  </span>
                  <Input
                    type="time"
                    value={d.windowStart}
                    aria-label={`Day ${i + 1} (${d.date}) start time`}
                    className="h-7 px-1.5 text-[11px]"
                    onChange={(e) => {
                      setDays((prev) =>
                        prev.map((x, idx) =>
                          idx === i ? { ...x, windowStart: e.target.value } : x,
                        ),
                      );
                      setDirty(true);
                    }}
                  />
                  <Input
                    type="time"
                    value={d.windowEnd}
                    aria-label={`Day ${i + 1} (${d.date}) end time`}
                    className="h-7 px-1.5 text-[11px]"
                    onChange={(e) => {
                      setDays((prev) =>
                        prev.map((x, idx) => (idx === i ? { ...x, windowEnd: e.target.value } : x)),
                      );
                      setDirty(true);
                    }}
                  />
                  <Input
                    type="number"
                    min={0}
                    max={n}
                    value={d.count}
                    aria-label={`Day ${i + 1} (${d.date}) drafts count`}
                    className="h-7 px-1.5 text-[11px] tabular-nums"
                    onChange={(e) => {
                      const count = Math.max(0, Number(e.target.value) || 0);
                      setDays((prev) => prev.map((x, idx) => (idx === i ? { ...x, count } : x)));
                      setDirty(true);
                    }}
                  />
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* Distribution (for window / multiday) */}
      {(mode === "window" || mode === "multiday") && (
        <div className="rounded-[9px] border border-[var(--color-border-subtle)] bg-[var(--color-workspace)] p-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-[12px] font-medium text-[var(--color-text)]">Spacing</span>
            <fieldset className="inline-flex rounded-[7px] border border-[var(--color-border-subtle)] bg-[var(--color-surface)] p-0.5">
              <legend className="sr-only">Spacing distribution</legend>
              {(["even", "variable"] as const).map((dist) => (
                <button
                  key={dist}
                  type="button"
                  aria-pressed={distribution === dist}
                  onClick={() => {
                    setDistribution(dist);
                    setDirty(true);
                  }}
                  className={cn(
                    "cursor-pointer rounded-[5px] px-2.5 py-1 text-[11px] font-medium",
                    distribution === dist
                      ? "bg-[var(--color-control)] text-[var(--color-text)]"
                      : "text-[var(--color-secondary)]",
                  )}
                >
                  {dist === "even" ? "Even" : "Variable"}
                </button>
              ))}
            </fieldset>
          </div>
          {distribution === "variable" && (
            <div className="mt-2 space-y-1.5 text-[11px] text-[var(--color-secondary)]">
              <div className="flex items-center justify-between gap-2">
                <span>Uses varied intervals within your window. Preview times update live.</span>
                <Button
                  variant="outline"
                  size="sm"
                  className="h-6 shrink-0 gap-1 px-2 text-[11px]"
                  onClick={() => {
                    setSeed(Math.floor(Math.random() * 100000) + 1);
                    setDirty(true);
                  }}
                >
                  <RefreshCw className="size-3" aria-hidden="true" />
                  Regenerate
                </Button>
              </div>
              <details className="text-[11px] text-[var(--color-tertiary)]">
                <summary className="cursor-pointer select-none hover:text-[var(--color-secondary)]">
                  Spacing details
                </summary>
                <p className="mt-1 leading-relaxed">
                  Deterministic layout seed{" "}
                  <code className="font-[family-name:var(--font-mono)] text-[var(--color-secondary)]">
                    {seed}
                  </code>
                  . Clicking Regenerate picks a new reproducible interval pattern before saving.
                </p>
              </details>
            </div>
          )}
        </div>
      )}

      {/* Timezone & Unified Delivery Operation (Phase 6C) */}
      <div className="space-y-2.5 rounded-[9px] border border-[var(--color-border-subtle)] bg-[var(--color-surface)] p-3 text-[12px]">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <label htmlFor="sched-delivery-op" className="font-medium text-[var(--color-text)]">
            Delivery operation
          </label>
          <select
            id="sched-delivery-op"
            value={deliveryOp}
            onChange={(e) => {
              setDeliveryOp(e.target.value as "default" | "independent" | "batch_push_at_end");
              setDirty(true);
            }}
            className="h-7 rounded-[7px] border border-[var(--color-border)] bg-[var(--color-workspace)] px-2 text-[11px] text-[var(--color-text)]"
          >
            <option value="default">Default ({formatDeliveryModeLabel(executionMode)})</option>
            {orderedDrafts.length === 1 && (
              <option value="independent">Independent commit &amp; push jobs</option>
            )}
            <option value="batch_push_at_end">
              {orderedDrafts.length === 1
                ? "Commit & scheduled push job"
                : "Commit multiple & push once at end"}
            </option>
          </select>
        </div>

        {deliveryOp !== "default" && (
          <div className="grid grid-cols-2 gap-2 rounded-[7px] border border-[var(--color-border-subtle)] bg-[var(--color-workspace)] p-2.5 text-[11px]">
            <label htmlFor="sched-push-remote" className="space-y-1">
              <span className="text-[var(--color-secondary)]">Remote</span>
              {remotes.length > 0 ? (
                <select
                  id="sched-push-remote"
                  value={pushRemote}
                  onChange={(e) => setPushRemote(e.target.value)}
                  className="h-7 w-full rounded-[6px] border border-[var(--color-border)] bg-[var(--color-surface)] px-1.5 text-[11px] text-[var(--color-text)]"
                >
                  {remotes.map((r) => (
                    <option key={r.name} value={r.name}>
                      {r.name} ({r.sanitized_url || "remote"})
                    </option>
                  ))}
                </select>
              ) : (
                <Input
                  id="sched-push-remote"
                  value={pushRemote}
                  onChange={(e) => setPushRemote(e.target.value)}
                  className="h-7 text-[11px]"
                />
              )}
            </label>
            <label htmlFor="sched-push-offset" className="space-y-1">
              <span className="text-[var(--color-secondary)]">
                Push delay after last commit (min)
              </span>
              <Input
                id="sched-push-offset"
                type="number"
                min={0}
                max={10080}
                value={pushTimeOffsetMins}
                onChange={(e) => setPushTimeOffsetMins(Math.max(0, Number(e.target.value) || 0))}
                className="h-7 text-[11px] tabular-nums"
              />
            </label>
            <p className="col-span-2 text-[10px] text-[var(--color-tertiary)]">
              Creates durable commit job(s) plus a dependent push job targeting the verified commit
              OID (never force-pushes).
            </p>
          </div>
        )}

        <div className="flex items-center gap-2 text-[var(--color-secondary)]">
          <Globe className="size-3.5 shrink-0 text-[var(--color-tertiary)]" aria-hidden="true" />
          <span>Local timezone:</span>
          <span className="truncate font-[family-name:var(--font-mono)] text-[11px] text-[var(--color-text)]">
            {timezoneLabel}
          </span>
        </div>
        {deliveryOp === "default" && (
          <div className="flex items-start gap-2 text-[var(--color-secondary)]">
            <Clock
              className="mt-0.5 size-3.5 shrink-0 text-[var(--color-tertiary)]"
              aria-hidden="true"
            />
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-0.5">
                <span className="font-medium text-[var(--color-text)]">
                  Delivery mode: {formatDeliveryModeLabel(executionMode)}
                </span>
                {onOpenSettings && (
                  <button
                    type="button"
                    onClick={requestOpenSettings}
                    className="cursor-pointer text-[11px] font-medium text-[var(--color-accent)] hover:underline"
                  >
                    Change in Settings
                  </button>
                )}
              </div>
              <p className="mt-0.5 text-[11px] leading-relaxed text-[var(--color-tertiary)]">
                Inherited from app default (Settings &rarr; Scheduling).{" "}
                {describeDeliveryMode(executionMode)}
              </p>
            </div>
          </div>
        )}
        {mode === "window" && windowStart > windowEnd && (
          <p className="rounded-[6px] border border-[color-mix(in_srgb,var(--color-warning)_30%,transparent)] bg-[color-mix(in_srgb,var(--color-warning)_8%,transparent)] px-2 py-1 text-[11px] text-[var(--color-warning)]">
            Start time is later than end time. Same-day windows require start earlier than end.
          </p>
        )}
        <p className="text-[11px] text-[var(--color-tertiary)]">
          Times use your OS local timezone (DST transitions resolved automatically). Scheduled
          deliveries require GitOutbox running and obey your missed-schedule policy if delayed.
        </p>
      </div>
    </div>
  );

  const previewSection = (
    <div className="flex h-full min-h-0 flex-col">
      <div className="mb-2 flex items-center justify-between gap-2">
        <span className="text-[11px] font-medium uppercase tracking-[0.06em] text-[var(--color-tertiary)]">
          Live delivery preview
        </span>
        {previewLoading && <Loader2 className="size-3.5 animate-spin text-[var(--color-accent)]" />}
      </div>

      {summary && (
        <div className="mb-2.5 grid grid-cols-2 gap-2 rounded-[9px] border border-[var(--color-border-subtle)] bg-[var(--color-workspace)] p-2.5 text-[11px]">
          <div>
            <span className="text-[var(--color-tertiary)]">First</span>
            <div className="font-[family-name:var(--font-mono)] text-[var(--color-text)]">
              {formatDateTime(summary.first, timeFormat)}
            </div>
          </div>
          <div>
            <span className="text-[var(--color-tertiary)]">Last</span>
            <div className="font-[family-name:var(--font-mono)] text-[var(--color-text)]">
              {formatDateTime(summary.last, timeFormat)}
            </div>
          </div>
          <div>
            <span className="text-[var(--color-tertiary)]">Span</span>
            <div className="font-[family-name:var(--font-mono)] text-[var(--color-text)]">
              {formatDuration(summary.duration)} ({summary.dayCount}d)
            </div>
          </div>
          <div>
            <span className="text-[var(--color-tertiary)]">
              {summary.hasPush ? "Operations" : "Deliveries"}
            </span>
            <div className="font-[family-name:var(--font-mono)] text-[var(--color-text)] tabular-nums">
              {summary.hasPush
                ? `${summary.commitCount} commit${summary.commitCount === 1 ? "" : "s"} + 1 push`
                : preview.length}
            </div>
          </div>
        </div>
      )}

      {previewError && (
        <div
          role="alert"
          className="mb-2.5 flex items-start gap-2 rounded-[8px] border border-[color-mix(in_srgb,var(--color-error)_32%,transparent)] bg-[color-mix(in_srgb,var(--color-error)_10%,var(--color-surface))] px-3 py-2 text-[12px] text-[var(--color-error)]"
        >
          <AlertTriangle className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
          <span>{previewError}</span>
        </div>
      )}

      {pastCount > 0 && !previewError && (
        <div className="mb-2.5 flex items-start gap-2 rounded-[8px] border border-[color-mix(in_srgb,var(--color-warning)_32%,transparent)] bg-[color-mix(in_srgb,var(--color-warning)_10%,var(--color-surface))] px-3 py-2 text-[11px] text-[var(--color-warning)]">
          <AlertTriangle className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
          <span>
            {pastCount} planned time{pastCount === 1 ? " is" : "s are"} in the past and will be
            handled according to your missed-schedule policy.
          </span>
        </div>
      )}

      <div className="min-h-0 flex-1 overflow-y-auto rounded-[9px] border border-[var(--color-border-subtle)] bg-[var(--color-workspace)]">
        {preview.length === 0 ? (
          <p className="p-4 text-center text-[12px] text-[var(--color-tertiary)]">
            Adjust scheduling options to preview planned times.
          </p>
        ) : (
          <ul className="divide-y divide-[var(--color-border-subtle)]">
            {preview.map((a, idx) => {
              const item = draftLookup.get(a.item_id);
              return (
                <li key={a.item_id} className="flex items-start gap-2.5 px-3 py-2 text-[12px]">
                  <span className="mt-0.5 w-5 shrink-0 font-[family-name:var(--font-mono)] text-[11px] text-[var(--color-tertiary)] tabular-nums">
                    #{idx + 1}
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="truncate font-medium text-[var(--color-text)]">
                      {sanitizeDisplayText(item?.title ?? `Draft #${a.item_id}`)}
                    </div>
                    <div className="mt-0.5 flex flex-wrap items-center gap-x-2 font-[family-name:var(--font-mono)] text-[11px] text-[var(--color-secondary)]">
                      <span>{formatShortDate(a.scheduled_time)}</span>
                      <span className="text-[var(--color-accent)]">
                        {formatShortTime(a.scheduled_time, timeFormat)}
                      </span>
                      {item?.target_branch && (
                        <span className="text-[var(--color-tertiary)]">
                          {sanitizeDisplayText(item.target_branch)}
                        </span>
                      )}
                      {deliveryOp !== "default" && (
                        <span className="text-[var(--color-tertiary)]">commit</span>
                      )}
                    </div>
                  </div>
                </li>
              );
            })}
            {deliveryOp !== "default" &&
              preview.length > 0 &&
              (() => {
                const lastCommitTs = Math.max(...preview.map((a) => a.scheduled_time));
                const pushDelayMins = Math.max(0, pushTimeOffsetMins);
                const pushTs = lastCommitTs + pushDelayMins * 60;
                const lastDraft = draftLookup.get(preview[preview.length - 1].item_id);
                const targetBranch = sanitizeDisplayText(lastDraft?.target_branch ?? "main");
                const remoteLabel = sanitizeDisplayText(pushRemote || "origin");
                return (
                  <li
                    data-testid="schedule-push-preview"
                    className="flex items-start gap-2.5 bg-[color-mix(in_srgb,var(--color-accent)_6%,transparent)] px-3 py-2.5 text-[12px]"
                  >
                    <span className="mt-0.5 w-5 shrink-0 font-[family-name:var(--font-mono)] text-[10px] font-semibold text-[var(--color-accent)]">
                      PUSH
                    </span>
                    <div className="min-w-0 flex-1">
                      <div className="truncate font-medium text-[var(--color-text)]">
                        Push to {remoteLabel}/{targetBranch}
                      </div>
                      <div className="mt-0.5 flex flex-wrap items-center gap-x-2 font-[family-name:var(--font-mono)] text-[11px] text-[var(--color-secondary)]">
                        <span>{formatShortDate(pushTs)}</span>
                        <span className="font-semibold text-[var(--color-accent)]">
                          {formatShortTime(pushTs, timeFormat)}
                        </span>
                        <span className="text-[var(--color-tertiary)]">
                          {pushDelayMins === 0
                            ? "immediately after final commit"
                            : `+${pushDelayMins} min delay`}
                        </span>
                      </div>
                      <div className="mt-0.5 text-[10px] text-[var(--color-tertiary)]">
                        Depends on commit #{preview.length} · explicit verified commit OID (no
                        force-push)
                      </div>
                    </div>
                  </li>
                );
              })()}
          </ul>
        )}
      </div>
    </div>
  );

  // Individual contextual side-panel mode
  if (isSingle) {
    const item = orderedDrafts[0] ?? drafts[0];
    if (!item) return null;
    return (
      <div
        className={cn(
          "fixed inset-0 z-50 flex justify-end bg-black/50",
          exiting ? "pointer-events-none animate-overlayExit" : "animate-overlayFade",
        )}
      >
        <button
          type="button"
          aria-label="Close scheduler backdrop"
          className="h-full flex-1 cursor-default border-0 bg-transparent"
          onClick={requestClose}
        />
        <aside
          ref={setPanelEl}
          aria-label={isReschedule ? "Reschedule delivery" : "Schedule draft"}
          className={cn(
            "flex h-full w-full max-w-[460px] flex-col border-l border-[var(--color-border)] bg-[var(--color-inspector)] text-[var(--color-text)] shadow-[var(--shadow-inspector)]",
            exiting ? "animate-drawerRightExit" : "animate-drawerRightEnter",
          )}
        >
          <div className="flex shrink-0 items-start justify-between gap-2 border-b border-[var(--color-border-subtle)] bg-[var(--color-surface)] px-5 py-3.5">
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <CalendarClock className="size-4 text-[var(--color-accent)]" aria-hidden="true" />
                <h2 className="text-[16px] font-semibold">
                  {isReschedule ? "Reschedule delivery" : "Schedule draft"}
                </h2>
              </div>
              <p className="mt-1 truncate text-[12px] text-[var(--color-secondary)]">
                {item.title}
              </p>
              <div className="mt-1 flex items-center gap-2 font-[family-name:var(--font-mono)] text-[11px] text-[var(--color-tertiary)]">
                <GitBranch className="size-3" aria-hidden="true" />
                <span>{item.target_branch}</span>
                <span>·</span>
                <span>
                  {item.files.length} {item.files.length === 1 ? "file" : "files"}
                </span>
              </div>
            </div>
            <IconButton label="Close scheduler" size="icon-sm" onClick={requestClose}>
              <X aria-hidden="true" />
            </IconButton>
          </div>

          <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-5 py-4">
            {configSection}
            {previewSection}
            {saveError && (
              <div
                role="alert"
                className="flex items-start gap-2 rounded-[8px] border border-[color-mix(in_srgb,var(--color-error)_35%,transparent)] bg-[color-mix(in_srgb,var(--color-error)_10%,var(--color-surface))] px-3 py-2 text-[12px] text-[var(--color-error)]"
              >
                <AlertTriangle className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
                <span>{saveError}</span>
              </div>
            )}
          </div>

          <div className="flex shrink-0 items-center justify-end gap-2 border-t border-[var(--color-border-subtle)] bg-[var(--color-surface)] px-5 py-3">
            <Button variant="ghost" size="sm" onClick={requestClose} disabled={saving}>
              Cancel
            </Button>
            <Button
              variant="primary"
              size="sm"
              onClick={handleConfirm}
              disabled={!canConfirm}
              title={
                !canConfirm
                  ? previewError ||
                    (previewLoading
                      ? "Waiting for valid schedule preview"
                      : "Preview must match current settings before scheduling")
                  : undefined
              }
            >
              {saving ? (
                <>
                  <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
                  Saving…
                </>
              ) : isReschedule ? (
                "Save schedule changes"
              ) : (
                "Schedule draft"
              )}
            </Button>
          </div>

          <DirtyConfirmDialog
            open={confirmDiscard}
            description="You have unsaved schedule changes."
            canSave={canConfirm}
            saveLabel={isReschedule ? "Save schedule" : "Schedule draft"}
            onContinue={() => {
              pendingSettingsRef.current = false;
              setConfirmDiscard(false);
            }}
            onDiscard={() => {
              const goSettings = pendingSettingsRef.current;
              pendingSettingsRef.current = false;
              setConfirmDiscard(false);
              if (goSettings && onOpenSettings) onOpenSettings();
              else onClose();
            }}
            onSave={() => {
              setConfirmDiscard(false);
              void handleConfirm();
            }}
          />
        </aside>
      </div>
    );
  }

  // Multi-draft dedicated 3-region workspace overlay
  const draftsPane = (
    <section
      aria-label="Selected drafts and ordering"
      className="flex h-full min-h-0 flex-col overflow-hidden rounded-[var(--radius-panel)] border border-[var(--color-border-subtle)] bg-[var(--color-panel)]"
    >
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-[var(--color-border-subtle)] bg-[var(--color-surface)] px-3 py-2.5">
        <div className="flex items-center gap-2">
          <h3 className="text-[13px] font-semibold">Drafts</h3>
          <Badge variant="neutral" className="tabular-nums">
            {orderedDrafts.length}
          </Badge>
        </div>
        <div className="flex items-center gap-1">
          <Button
            variant="ghost"
            size="sm"
            className="h-7 gap-1 px-2 text-[11px]"
            onClick={applyShuffle}
          >
            <Shuffle className="size-3" aria-hidden="true" />
            Shuffle
          </Button>
          {shuffled && (
            <Button
              variant="ghost"
              size="sm"
              className="h-7 gap-1 px-2 text-[11px]"
              onClick={resetOrder}
            >
              <RotateCcw className="size-3" aria-hidden="true" />
              Reset
            </Button>
          )}
        </div>
      </div>

      <ul className="min-h-0 flex-1 divide-y divide-[var(--color-border-subtle)] overflow-y-auto">
        {orderedDrafts.map((d, idx) => (
          <li
            key={d.id}
            className="flex items-center gap-2 px-3 py-2 hover:bg-[var(--color-hover)]"
          >
            <span className="w-5 shrink-0 font-[family-name:var(--font-mono)] text-[11px] text-[var(--color-tertiary)] tabular-nums">
              #{idx + 1}
            </span>
            <div className="min-w-0 flex-1">
              <div className="truncate text-[12px] font-medium text-[var(--color-text)]">
                {d.title}
              </div>
              <div className="truncate font-[family-name:var(--font-mono)] text-[10px] text-[var(--color-tertiary)]">
                {d.target_branch} · {d.files.length} {d.files.length === 1 ? "file" : "files"}
              </div>
            </div>
            <div className="flex shrink-0 items-center gap-0.5">
              <IconButton
                label={`Move draft ${idx + 1} up`}
                size="icon-sm"
                className="size-6"
                disabled={idx === 0}
                onClick={() => moveDraft(idx, idx - 1)}
              >
                <ArrowUp className="size-3" aria-hidden="true" />
              </IconButton>
              <IconButton
                label={`Move draft ${idx + 1} down`}
                size="icon-sm"
                className="size-6"
                disabled={idx === orderedDrafts.length - 1}
                onClick={() => moveDraft(idx, idx + 1)}
              >
                <ArrowDown className="size-3" aria-hidden="true" />
              </IconButton>
              <IconButton
                label={`Remove ${d.title} from scheduling session`}
                size="icon-sm"
                className="size-6 hover:text-[var(--color-error)]"
                onClick={() => {
                  setOrderedDrafts((prev) => prev.filter((x) => x.id !== d.id));
                  setDirty(true);
                }}
              >
                <X className="size-3" aria-hidden="true" />
              </IconButton>
            </div>
          </li>
        ))}
      </ul>
      <div className="shrink-0 border-t border-[var(--color-border-subtle)] bg-[var(--color-workspace)] px-3 py-2 text-[11px] text-[var(--color-tertiary)]">
        Removing a draft here keeps it saved in Drafts &amp; Queue.
      </div>
    </section>
  );

  return (
    <div
      className={cn(
        "fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4",
        exiting ? "pointer-events-none animate-overlayExit" : "animate-overlayFade",
      )}
    >
      <div
        ref={setPanelEl}
        role="dialog"
        aria-modal="true"
        aria-label="Multi-draft schedule planner"
        className={cn(
          "flex h-[min(88vh,780px)] w-full max-w-[1180px] flex-col overflow-hidden rounded-[var(--radius-dialog)] border border-[var(--color-border)] bg-[var(--color-workspace)] shadow-[var(--shadow-inspector)]",
          exiting ? "animate-dialogExit" : "animate-dialogEnter",
        )}
      >
        {/* Header */}
        <header className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-[var(--color-border-subtle)] bg-[var(--color-surface)] px-5 py-3">
          <div className="flex items-center gap-2.5">
            <CalendarClock className="size-4 text-[var(--color-accent)]" aria-hidden="true" />
            <h2 className="text-[16px] font-semibold">Schedule {orderedDrafts.length} drafts</h2>
            {shuffled && <Badge variant="info">Shuffled</Badge>}
          </div>

          <div className="flex items-center gap-2">
            {isNarrow && (
              <div
                role="tablist"
                className="inline-flex rounded-[8px] border border-[var(--color-border-subtle)] bg-[var(--color-panel)] p-0.5"
              >
                {(["drafts", "config", "preview"] as const).map((p) => (
                  <button
                    key={p}
                    type="button"
                    role="tab"
                    aria-selected={narrowPane === p}
                    onClick={() => setNarrowPane(p)}
                    className={cn(
                      "cursor-pointer rounded-[6px] px-2.5 py-1 text-[11px] font-medium capitalize",
                      narrowPane === p
                        ? "bg-[var(--color-control)] text-[var(--color-text)]"
                        : "text-[var(--color-secondary)]",
                    )}
                  >
                    {p}
                  </button>
                ))}
              </div>
            )}
            <IconButton label="Close schedule planner" size="icon-sm" onClick={requestClose}>
              <X aria-hidden="true" />
            </IconButton>
          </div>
        </header>

        {/* Body */}
        <div className="min-h-0 flex-1 p-3">
          {isNarrow ? (
            narrowPane === "drafts" ? (
              draftsPane
            ) : narrowPane === "preview" ? (
              <div className="h-full rounded-[var(--radius-panel)] border border-[var(--color-border-subtle)] bg-[var(--color-panel)] p-3">
                {previewSection}
              </div>
            ) : (
              <div className="h-full overflow-y-auto rounded-[var(--radius-panel)] border border-[var(--color-border-subtle)] bg-[var(--color-panel)] p-4">
                {configSection}
              </div>
            )
          ) : isMedium ? (
            <div className="grid h-full min-h-0 grid-cols-[minmax(310px,1.15fr)_minmax(280px,1fr)] gap-3">
              <div className="min-h-0 overflow-y-auto rounded-[var(--radius-panel)] border border-[var(--color-border-subtle)] bg-[var(--color-panel)] p-4">
                {configSection}
              </div>
              <div className="flex min-h-0 flex-col gap-3">
                <div className="h-[205px] shrink-0">{draftsPane}</div>
                <div className="min-h-0 flex-1 rounded-[var(--radius-panel)] border border-[var(--color-border-subtle)] bg-[var(--color-panel)] p-3">
                  {previewSection}
                </div>
              </div>
            </div>
          ) : (
            <div className="grid h-full min-h-0 grid-cols-[minmax(240px,290px)_minmax(340px,1fr)_minmax(280px,340px)] gap-3">
              {draftsPane}
              <div className="min-h-0 overflow-y-auto rounded-[var(--radius-panel)] border border-[var(--color-border-subtle)] bg-[var(--color-panel)] p-4">
                {configSection}
              </div>
              <div className="min-h-0 rounded-[var(--radius-panel)] border border-[var(--color-border-subtle)] bg-[var(--color-panel)] p-3">
                {previewSection}
              </div>
            </div>
          )}
        </div>

        {saveError && (
          <div
            role="alert"
            className="mx-3 mb-2 flex items-center gap-2 rounded-[8px] border border-[color-mix(in_srgb,var(--color-error)_35%,transparent)] bg-[color-mix(in_srgb,var(--color-error)_10%,var(--color-surface))] px-3 py-2 text-[12px] text-[var(--color-error)]"
          >
            <AlertTriangle className="size-3.5 shrink-0" aria-hidden="true" />
            <span>Failed to schedule drafts (drafts preserved): {saveError}</span>
          </div>
        )}

        {/* Footer */}
        <footer className="flex shrink-0 items-center justify-between gap-3 border-t border-[var(--color-border-subtle)] bg-[var(--color-surface)] px-5 py-3">
          <span className="text-[12px] text-[var(--color-secondary)]">
            {summary
              ? summary.hasPush
                ? `${summary.commitCount} commit${summary.commitCount === 1 ? "" : "s"} + 1 push · ${formatDuration(summary.duration)} across ${summary.dayCount} day${summary.dayCount === 1 ? "" : "s"}`
                : `${preview.length} deliveries · ${formatDuration(summary.duration)} across ${summary.dayCount} day${summary.dayCount === 1 ? "" : "s"}`
              : previewError
                ? "Fix configuration to preview schedule"
                : "Computing schedule preview…"}
          </span>
          <div className="flex items-center gap-2">
            <Button variant="ghost" size="sm" onClick={requestClose} disabled={saving}>
              Cancel
            </Button>
            <Button
              variant="primary"
              size="sm"
              onClick={handleConfirm}
              disabled={!canConfirm}
              title={
                !canConfirm
                  ? previewError ||
                    (previewLoading
                      ? "Waiting for valid schedule preview"
                      : "Preview must match current settings before scheduling")
                  : undefined
              }
            >
              {saving ? (
                <>
                  <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
                  Scheduling…
                </>
              ) : (
                `Schedule ${orderedDrafts.length} draft${orderedDrafts.length === 1 ? "" : "s"}`
              )}
            </Button>
          </div>
        </footer>

        <DirtyConfirmDialog
          open={confirmDiscard}
          title="Discard unsaved schedule?"
          description="Your drafts will remain unscheduled and unchanged."
          canSave={canConfirm}
          saveLabel={`Schedule ${orderedDrafts.length} drafts`}
          onContinue={() => {
            pendingSettingsRef.current = false;
            setConfirmDiscard(false);
          }}
          onDiscard={() => {
            const goSettings = pendingSettingsRef.current;
            pendingSettingsRef.current = false;
            setConfirmDiscard(false);
            if (goSettings && onOpenSettings) onOpenSettings();
            else onClose();
          }}
          onSave={() => {
            setConfirmDiscard(false);
            void handleConfirm();
          }}
        />
      </div>
    </div>
  );
}
