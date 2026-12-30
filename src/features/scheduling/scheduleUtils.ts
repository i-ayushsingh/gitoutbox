// Pure local-time scheduling, calendar, and presentation utilities.
// Keeps date math consistent across Timeline, Calendar, List, and ScheduleComposer.
// Authoritative slot calculation still lives in Rust (api.computeSchedule).

export type ScheduleMode = "exact" | "interval" | "window" | "multiday";
export type Distribution = "even" | "variable";
export type TimeFormatPref = "system" | "12h" | "24h";

export function hour12Option(timeFormat: TimeFormatPref = "system"): boolean | undefined {
  if (timeFormat === "12h") return true;
  if (timeFormat === "24h") return false;
  return undefined;
}

export function isAttentionStatus(status: string): boolean {
  return status === "Paused" || status === "Failed";
}

export function isPushPendingStatus(status: string): boolean {
  return status === "PushPending";
}

export function validateSchedulePreviewResponse(opts: {
  mode: ScheduleMode;
  itemCount: number;
  orderedIds: number[];
  response: { item_index: number; scheduled_time: number }[];
  windowStart?: number | null;
  windowEnd?: number | null;
  intervalStart?: number | null;
  intervalSeconds?: number | null;
  days?: {
    day_start: number;
    window_start_offset: number;
    window_end_offset: number;
    item_count: number;
  }[];
}): { assignments: { item_id: number; scheduled_time: number }[] } {
  const { mode, itemCount, orderedIds, response } = opts;
  if (!Array.isArray(response) || response.length !== itemCount) {
    throw new Error(
      `Preview mismatch: expected ${itemCount} assignment${itemCount === 1 ? "" : "s"}, received ${Array.isArray(response) ? response.length : 0}.`,
    );
  }
  const seenIndices = new Set<number>();
  const seenIds = new Set<number>();
  const mapped: { item_id: number; scheduled_time: number }[] = [];

  for (const entry of response) {
    if (
      !Number.isInteger(entry?.item_index) ||
      entry.item_index < 0 ||
      entry.item_index >= itemCount
    ) {
      throw new Error("Preview returned an invalid draft index.");
    }
    if (seenIndices.has(entry.item_index)) {
      throw new Error("Preview returned duplicate draft assignments.");
    }
    if (!Number.isFinite(entry.scheduled_time) || entry.scheduled_time <= 0) {
      throw new Error("Preview returned an invalid timestamp.");
    }
    const itemId = orderedIds[entry.item_index];
    if (itemId == null || seenIds.has(itemId)) {
      throw new Error("Draft selection changed while computing schedule preview.");
    }
    seenIndices.add(entry.item_index);
    seenIds.add(itemId);
    mapped.push({ item_id: itemId, scheduled_time: Math.trunc(entry.scheduled_time) });
  }

  if (mode === "window" && opts.windowStart != null && opts.windowEnd != null) {
    for (const a of mapped) {
      if (a.scheduled_time < opts.windowStart || a.scheduled_time > opts.windowEnd) {
        throw new Error("Preview returned a timestamp outside the configured window.");
      }
    }
  }

  if (mode === "interval" && opts.intervalStart != null && opts.intervalSeconds != null) {
    for (let i = 0; i < mapped.length; i++) {
      const expected = opts.intervalStart + i * opts.intervalSeconds;
      if (mapped[i].scheduled_time !== expected) {
        throw new Error("Preview interval timestamps do not match the configured cadence.");
      }
    }
  }

  if (mode === "multiday" && opts.days && opts.days.length > 0) {
    const counts = new Array<number>(opts.days.length).fill(0);
    for (const a of mapped) {
      const dayIdx = opts.days.findIndex((d) => {
        const start = d.day_start + d.window_start_offset;
        const end = d.day_start + d.window_end_offset;
        return a.scheduled_time >= start && a.scheduled_time <= end;
      });
      if (dayIdx === -1) {
        throw new Error("Preview returned a timestamp outside the configured multi-day windows.");
      }
      counts[dayIdx] += 1;
    }
    for (let i = 0; i < opts.days.length; i++) {
      if (counts[i] !== opts.days[i].item_count) {
        throw new Error(
          `Preview allocation mismatch: day ${i + 1} has ${counts[i]} items, expected ${opts.days[i].item_count}.`,
        );
      }
    }
  }

  return { assignments: mapped };
}

export function formatStatusLabel(status: string): string {
  switch (status) {
    case "PushPending":
    case "push_pending":
      return "Push pending";
    case "push_failed":
      return "Push failed";
    case "commit_only":
    case "commit":
      return "Commit only";
    case "commit_and_push":
      return "Commit & push";
    case "push_at_end":
      return "Push at end";
    default:
      return status.includes("_")
        ? status.replaceAll("_", " ").replace(/^\w/, (c) => c.toUpperCase())
        : status;
  }
}

export function getDefaultMultiDayStartDate(
  now: Date = new Date(),
  windowEndHour = 17,
  windowEndMinute = 0,
): string {
  const todayWindowEnd = new Date(
    now.getFullYear(),
    now.getMonth(),
    now.getDate(),
    windowEndHour,
    windowEndMinute,
    0,
    0,
  );
  // If today's default window has already ended (or ends within 5 min), start tomorrow.
  if (now.getTime() >= todayWindowEnd.getTime() - 5 * 60_000) {
    const tomorrow = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
    return formatLocalDateKey(tomorrow);
  }
  return formatLocalDateKey(now);
}

export function computeDefaultScheduleAnchor(now: Date = new Date()): {
  defaultDate: string;
  defaultStart: string;
  defaultEnd: string;
  multiDayStart: string;
} {
  const nextHour = new Date(now.getTime() + 60 * 60_000);
  const defaultDate = formatLocalDateKey(nextHour);
  const defaultStart = formatLocalTimeInput(nextHour);
  const endCandidate = new Date(nextHour.getTime() + 2 * 60 * 60_000);
  const defaultEnd =
    formatLocalDateKey(endCandidate) === defaultDate ? formatLocalTimeInput(endCandidate) : "23:59";
  // Ensure default window always has end > start even right before midnight.
  const safeStart = defaultStart >= defaultEnd ? "23:50" : defaultStart;
  const safeEnd = defaultStart >= defaultEnd ? "23:59" : defaultEnd;
  return {
    defaultDate,
    defaultStart: safeStart,
    defaultEnd: safeEnd,
    multiDayStart: getDefaultMultiDayStartDate(now),
  };
}

export function formatLocalDateKey(date: Date): string {
  const yyyy = date.getFullYear();
  const mm = String(date.getMonth() + 1).padStart(2, "0");
  const dd = String(date.getDate()).padStart(2, "0");
  return `${yyyy}-${mm}-${dd}`;
}

export function formatLocalTimeInput(date: Date): string {
  const hh = String(date.getHours()).padStart(2, "0");
  const min = String(date.getMinutes()).padStart(2, "0");
  return `${hh}:${min}`;
}

export function parseLocalDateTime(dateStr: string, timeStr: string): Date | null {
  const dParts = dateStr.split("-").map(Number);
  const tParts = timeStr.split(":").map(Number);
  if (
    dParts.length !== 3 ||
    tParts.length !== 2 ||
    dParts.some((n) => !Number.isFinite(n)) ||
    tParts.some((n) => !Number.isFinite(n))
  ) {
    return null;
  }
  const [y, m, d] = dParts;
  const [h, min] = tParts;
  if (m < 1 || m > 12 || d < 1 || d > 31 || h < 0 || h > 23 || min < 0 || min > 59) {
    return null;
  }
  const dt = new Date(y, m - 1, d, h, min, 0, 0);
  // Reject overflowed dates like Feb 30 -> Mar 2.
  if (
    dt.getFullYear() !== y ||
    dt.getMonth() !== m - 1 ||
    dt.getDate() !== d ||
    dt.getHours() !== h ||
    dt.getMinutes() !== min
  ) {
    return null;
  }
  return dt;
}

export function toEpochSeconds(dateStr: string, timeStr: string): number | null {
  const dt = parseLocalDateTime(dateStr, timeStr);
  if (!dt) return null;
  return Math.floor(dt.getTime() / 1000);
}

export function getLocalTimezoneLabel(now: Date = new Date()): string {
  const tzName = (() => {
    try {
      return Intl.DateTimeFormat().resolvedOptions().timeZone || "Local";
    } catch {
      return "Local";
    }
  })();
  const offsetMin = -now.getTimezoneOffset();
  const sign = offsetMin >= 0 ? "+" : "-";
  const abs = Math.abs(offsetMin);
  const hh = String(Math.floor(abs / 60)).padStart(2, "0");
  const mm = String(abs % 60).padStart(2, "0");
  return `${tzName} (UTC${sign}${hh}:${mm})`;
}

export function formatShortTime(epochSec: number, timeFormat: TimeFormatPref = "system"): string {
  const h12 = hour12Option(timeFormat);
  return new Date(epochSec * 1000).toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit",
    ...(h12 !== undefined ? { hour12: h12 } : {}),
  });
}

export function formatShortDate(epochSec: number): string {
  return new Date(epochSec * 1000).toLocaleDateString([], {
    weekday: "short",
    month: "short",
    day: "numeric",
  });
}

export function formatDateTime(epochSec: number, timeFormat: TimeFormatPref = "system"): string {
  const h12 = hour12Option(timeFormat);
  return new Date(epochSec * 1000).toLocaleString([], {
    weekday: "short",
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    ...(h12 !== undefined ? { hour12: h12 } : {}),
  });
}

export function formatExactDateTime(
  epochSec: number,
  timeFormat: TimeFormatPref = "system",
): string {
  const h12 = hour12Option(timeFormat);
  return new Date(epochSec * 1000).toLocaleString([], {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    ...(h12 !== undefined ? { hour12: h12 } : {}),
  });
}

export function formatDuration(seconds: number): string {
  if (seconds <= 0) return "0 min";
  const totalMin = Math.round(seconds / 60);
  if (totalMin < 60) return `${totalMin} min`;
  const days = Math.floor(totalMin / 1440);
  const remMin = totalMin % 1440;
  const hours = Math.floor(remMin / 60);
  const mins = remMin % 60;
  const parts: string[] = [];
  if (days > 0) parts.push(`${days}d`);
  if (hours > 0) parts.push(`${hours}h`);
  if (mins > 0 && days === 0) parts.push(`${mins}m`);
  return parts.join(" ");
}

export interface ConveniencePreset {
  id: string;
  label: string;
  dateStr: string;
  timeStr: string;
  epoch: number;
}

export function getConveniencePresets(now: Date = new Date()): ConveniencePreset[] {
  const mk = (id: string, label: string, dt: Date): ConveniencePreset => ({
    id,
    label,
    dateStr: formatLocalDateKey(dt),
    timeStr: formatLocalTimeInput(dt),
    epoch: Math.floor(dt.getTime() / 1000),
  });
  const plus15 = new Date(now.getTime() + 15 * 60_000);
  const plus30 = new Date(now.getTime() + 30 * 60_000);
  const plus60 = new Date(now.getTime() + 60 * 60_000);
  const tomorrow = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 9, 0, 0, 0);
  return [
    mk("15m", "In 15 min", plus15),
    mk("30m", "In 30 min", plus30),
    mk("1h", "In 1 hour", plus60),
    mk("tomorrow", "Tomorrow 9:00", tomorrow),
  ];
}

export function formatDeliveryModeLabel(mode: string): string {
  switch (mode) {
    case "commit_only":
    case "commit":
      return "Commit only";
    case "commit_and_push":
      return "Commit & push";
    case "push_at_end":
      return "Push at end";
    default:
      return mode.replaceAll("_", " ");
  }
}

export function describeDeliveryMode(mode: string): string {
  switch (mode) {
    case "commit_only":
    case "commit":
      return "Creates local Git commits only. Nothing is pushed to any remote.";
    case "commit_and_push":
      return "Creates each commit and pushes immediately after it succeeds. Push failures pause in Push pending without re-committing.";
    case "push_at_end":
      return "Commits all due items locally, then runs a single push at the end. Git push may include other outgoing commits on the branch.";
    default:
      return "Follows the application delivery mode configured in Settings.";
  }
}

export interface CalendarDayCell {
  date: Date;
  key: string;
  dayNum: number;
  inCurrentMonth: boolean;
  isToday: boolean;
}

export function buildMonthGrid(
  year: number,
  month: number,
  today: Date = new Date(),
): CalendarDayCell[] {
  const firstOfMonth = new Date(year, month, 1);
  const startOffset = firstOfMonth.getDay(); // 0 = Sunday
  const todayKey = formatLocalDateKey(today);
  const cells: CalendarDayCell[] = [];
  for (let i = 0; i < 42; i++) {
    const dt = new Date(year, month, 1 - startOffset + i);
    const key = formatLocalDateKey(dt);
    cells.push({
      date: dt,
      key,
      dayNum: dt.getDate(),
      inCurrentMonth: dt.getMonth() === month && dt.getFullYear() === year,
      isToday: key === todayKey,
    });
  }
  return cells;
}

export function buildWeekDays(anchor: Date, today: Date = new Date()): CalendarDayCell[] {
  const startOfWeek = new Date(
    anchor.getFullYear(),
    anchor.getMonth(),
    anchor.getDate() - anchor.getDay(),
  );
  const todayKey = formatLocalDateKey(today);
  const days: CalendarDayCell[] = [];
  for (let i = 0; i < 7; i++) {
    const dt = new Date(
      startOfWeek.getFullYear(),
      startOfWeek.getMonth(),
      startOfWeek.getDate() + i,
    );
    const key = formatLocalDateKey(dt);
    days.push({
      date: dt,
      key,
      dayNum: dt.getDate(),
      inCurrentMonth: dt.getMonth() === anchor.getMonth(),
      isToday: key === todayKey,
    });
  }
  return days;
}

/** Deterministic seeded Fisher-Yates shuffle returning a new index permutation. */
export function seededOrder(length: number, seed: number): number[] {
  const indices = Array.from({ length }, (_, i) => i);
  let state = seed >>> 0 || 1;
  const next = () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 4294967296;
  };
  for (let i = indices.length - 1; i > 0; i--) {
    const j = Math.floor(next() * (i + 1));
    [indices[i], indices[j]] = [indices[j], indices[i]];
  }
  return indices;
}
