import { ArrowDown, ArrowUp, ChevronLeft, ChevronRight } from "lucide-react";
import { useMemo, useState } from "react";
import { Badge, Button, IconButton } from "../../components/ui";
import { useAppearance } from "../../design-system/themes/themeEngine";
import type { QueueItem, Repository } from "../../lib/ipc";
import { cn } from "../../lib/utils";
import {
  buildMonthGrid,
  buildWeekDays,
  formatDateTime,
  formatDeliveryModeLabel,
  formatLocalDateKey,
  formatShortTime,
  formatStatusLabel,
} from "../scheduling/scheduleUtils";

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

function statusTone(status: string): "neutral" | "info" | "success" | "warning" | "error" {
  switch (status) {
    case "Completed":
      return "success";
    case "Scheduled":
    case "Running":
    case "PushPending":
      return "info";
    case "Paused":
    case "Failed":
      return "error";
    default:
      return "warning";
  }
}

export function OutboxCalendarView({
  items,
  reposById,
  selectedId,
  onSelect,
}: {
  items: QueueItem[];
  reposById: Map<number, Repository>;
  selectedId: number | null;
  onSelect: (id: number) => void;
}) {
  const { timeFormat } = useAppearance();
  const [calMode, setCalMode] = useState<"month" | "week">("month");
  const [anchor, setAnchor] = useState(() => new Date());
  const [expandedDayKey, setExpandedDayKey] = useState<string | null>(null);

  const itemsByDay = useMemo(() => {
    const map = new Map<string, QueueItem[]>();
    for (const item of items) {
      if (!item.scheduled_time) continue;
      const key = formatLocalDateKey(new Date(item.scheduled_time * 1000));
      const list = map.get(key) ?? [];
      list.push(item);
      map.set(key, list);
    }
    for (const list of map.values()) {
      list.sort((a, b) => (a.scheduled_time ?? 0) - (b.scheduled_time ?? 0));
    }
    return map;
  }, [items]);

  const monthCells = useMemo(
    () => buildMonthGrid(anchor.getFullYear(), anchor.getMonth()),
    [anchor],
  );
  const weekDays = useMemo(() => buildWeekDays(anchor), [anchor]);

  const heading =
    calMode === "month"
      ? anchor.toLocaleDateString([], { month: "long", year: "numeric" })
      : (() => {
          const first = weekDays[0]?.date;
          const last = weekDays[6]?.date;
          if (!first || !last) return "";
          return `${first.toLocaleDateString([], { month: "short", day: "numeric" })} – ${last.toLocaleDateString([], { month: "short", day: "numeric", year: "numeric" })}`;
        })();

  const stepPeriod = (delta: number) => {
    setExpandedDayKey(null);
    setAnchor((prev) =>
      calMode === "month"
        ? new Date(prev.getFullYear(), prev.getMonth() + delta, 1)
        : new Date(prev.getFullYear(), prev.getMonth(), prev.getDate() + delta * 7),
    );
  };

  return (
    <div className="flex h-full min-h-0 flex-col overflow-hidden">
      {/* Calendar toolbar */}
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-[var(--color-border-subtle)] bg-[var(--color-surface)] px-4 py-2">
        <div className="flex items-center gap-2">
          <h3 className="min-w-[160px] text-[14px] font-semibold text-[var(--color-text)]">
            {heading}
          </h3>
          <div className="flex items-center gap-1">
            <IconButton label="Previous period" size="icon-sm" onClick={() => stepPeriod(-1)}>
              <ChevronLeft className="size-4" aria-hidden="true" />
            </IconButton>
            <Button
              variant="outline"
              size="sm"
              className="h-7 px-2.5 text-[12px]"
              onClick={() => {
                setExpandedDayKey(null);
                setAnchor(new Date());
              }}
            >
              Today
            </Button>
            <IconButton label="Next period" size="icon-sm" onClick={() => stepPeriod(1)}>
              <ChevronRight className="size-4" aria-hidden="true" />
            </IconButton>
          </div>
        </div>

        <fieldset className="inline-flex rounded-[7px] border border-[var(--color-border-subtle)] bg-[var(--color-panel)] p-0.5">
          <legend className="sr-only">Calendar range</legend>
          {(["month", "week"] as const).map((m) => (
            <button
              key={m}
              type="button"
              aria-pressed={calMode === m}
              onClick={() => setCalMode(m)}
              className={cn(
                "cursor-pointer rounded-[5px] px-2.5 py-1 text-[11px] font-medium capitalize",
                calMode === m
                  ? "bg-[var(--color-control)] text-[var(--color-text)]"
                  : "text-[var(--color-secondary)]",
              )}
            >
              {m}
            </button>
          ))}
        </fieldset>
      </div>

      {/* Weekday header */}
      <div className="grid shrink-0 grid-cols-7 border-b border-[var(--color-border-subtle)] bg-[var(--color-workspace)] text-center text-[11px] font-medium uppercase tracking-[0.06em] text-[var(--color-tertiary)]">
        {WEEKDAYS.map((day) => (
          <div key={day} className="py-1.5">
            {day}
          </div>
        ))}
      </div>

      {calMode === "month" ? (
        <div className="grid min-h-0 flex-1 grid-cols-7 grid-rows-6 overflow-y-auto">
          {monthCells.map((cell) => {
            const dayItems = itemsByDay.get(cell.key) ?? [];
            const isExpanded = expandedDayKey === cell.key;
            const visible = isExpanded ? dayItems : dayItems.slice(0, 3);
            const overflow = dayItems.length - visible.length;
            return (
              <div
                key={cell.key}
                className={cn(
                  "flex min-h-[96px] flex-col gap-1 border-r border-b border-[var(--color-border-subtle)] p-1.5 last:border-r-0",
                  cell.inCurrentMonth
                    ? "bg-[var(--color-panel)]"
                    : "bg-[var(--color-workspace)] opacity-60",
                )}
              >
                <div className="flex items-center justify-between">
                  <span
                    className={cn(
                      "inline-flex size-5 items-center justify-center rounded-full font-[family-name:var(--font-mono)] text-[11px] tabular-nums",
                      cell.isToday
                        ? "bg-[var(--color-action)] font-semibold text-[var(--color-on-action)]"
                        : "text-[var(--color-secondary)]",
                    )}
                  >
                    {cell.dayNum}
                  </span>
                  {dayItems.length > 0 && (
                    <span className="font-[family-name:var(--font-mono)] text-[10px] text-[var(--color-tertiary)] tabular-nums">
                      {dayItems.length}
                    </span>
                  )}
                </div>

                <div className="flex flex-col gap-0.5">
                  {visible.map((item) => {
                    const active = item.id === selectedId;
                    const isWarn = item.status === "Paused" || item.status === "Failed";
                    return (
                      <button
                        key={item.id}
                        type="button"
                        onClick={() => onSelect(item.id)}
                        title={`${item.title} (${reposById.get(item.repository_id)?.name ?? ""})`}
                        className={cn(
                          "flex w-full cursor-pointer items-center gap-1 truncate rounded-[5px] border px-1.5 py-0.5 text-left text-[10px] transition-colors",
                          active
                            ? "border-[var(--color-accent)] bg-[var(--color-selected)] text-[var(--color-text)]"
                            : isWarn
                              ? "border-[color-mix(in_srgb,var(--color-warning)_40%,transparent)] bg-[color-mix(in_srgb,var(--color-warning)_12%,transparent)] text-[var(--color-warning)]"
                              : "border-[var(--color-border-subtle)] bg-[var(--color-surface)] text-[var(--color-text)] hover:bg-[var(--color-hover)]",
                        )}
                      >
                        {item.scheduled_time && (
                          <span className="shrink-0 font-[family-name:var(--font-mono)] text-[var(--color-tertiary)]">
                            {formatShortTime(item.scheduled_time, timeFormat)}
                          </span>
                        )}
                        <span className="truncate">{item.title}</span>
                      </button>
                    );
                  })}
                  {overflow > 0 && (
                    <button
                      type="button"
                      onClick={() => setExpandedDayKey(cell.key)}
                      className="cursor-pointer rounded px-1 py-0.5 text-left text-[10px] font-medium text-[var(--color-accent)] hover:underline"
                    >
                      +{overflow} more
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      ) : (
        <div className="grid min-h-0 flex-1 grid-cols-7 overflow-y-auto">
          {weekDays.map((cell) => {
            const dayItems = itemsByDay.get(cell.key) ?? [];
            return (
              <div
                key={cell.key}
                className={cn(
                  "flex min-h-[260px] flex-col gap-1.5 border-r border-[var(--color-border-subtle)] p-2 last:border-r-0",
                  cell.isToday
                    ? "bg-[color-mix(in_srgb,var(--color-brand)_5%,var(--color-panel))]"
                    : dayItems.length === 0
                      ? "bg-[var(--color-workspace)]/65"
                      : "bg-[var(--color-panel)]",
                )}
              >
                <div className="flex items-center justify-between border-b border-[var(--color-border-subtle)] pb-1.5">
                  <span
                    className={cn(
                      "inline-flex h-6 min-w-6 items-center justify-center rounded-full px-1.5 font-[family-name:var(--font-mono)] text-[12px] font-medium tabular-nums",
                      cell.isToday
                        ? "bg-[var(--color-action)] text-[var(--color-on-action)]"
                        : "text-[var(--color-text)]",
                    )}
                  >
                    {cell.dayNum}
                  </span>
                  {dayItems.length > 0 && (
                    <span className="rounded-[4px] bg-[var(--color-elevated)] px-1.5 py-0.5 font-[family-name:var(--font-mono)] text-[10px] text-[var(--color-secondary)] tabular-nums">
                      {dayItems.length}
                    </span>
                  )}
                </div>

                {dayItems.length === 0 ? (
                  <div className="flex flex-1 items-center justify-center">
                    <span className="text-[10px] text-[var(--color-tertiary)]/70">
                      No deliveries
                    </span>
                  </div>
                ) : (
                  dayItems.map((item) => {
                    const active = item.id === selectedId;
                    const repoName = reposById.get(item.repository_id)?.name;
                    return (
                      <button
                        key={item.id}
                        type="button"
                        onClick={() => onSelect(item.id)}
                        className={cn(
                          "flex w-full cursor-pointer flex-col gap-0.5 rounded-[7px] border p-2 text-left transition-colors",
                          active
                            ? "border-[var(--color-accent)] bg-[var(--color-selected)]"
                            : "border-[var(--color-border-subtle)] bg-[var(--color-surface)] hover:bg-[var(--color-hover)]",
                        )}
                      >
                        <div className="flex items-center justify-between gap-1 font-[family-name:var(--font-mono)] text-[10px] text-[var(--color-accent)]">
                          <span>
                            {item.scheduled_time
                              ? formatShortTime(item.scheduled_time, timeFormat)
                              : "—"}
                          </span>
                          <Badge variant={statusTone(item.status)} className="px-1 py-0 text-[9px]">
                            {formatStatusLabel(item.status)}
                          </Badge>
                        </div>
                        <span className="line-clamp-2 text-[11px] font-medium text-[var(--color-text)]">
                          {item.title}
                        </span>
                        {repoName && (
                          <span className="truncate font-[family-name:var(--font-mono)] text-[10px] text-[var(--color-tertiary)]">
                            {repoName}
                          </span>
                        )}
                      </button>
                    );
                  })
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

type SortKey = "time" | "title" | "repo" | "status" | "files";

export function OutboxListView({
  items,
  reposById,
  selectedId,
  onSelect,
}: {
  items: QueueItem[];
  reposById: Map<number, Repository>;
  selectedId: number | null;
  onSelect: (id: number) => void;
}) {
  const { timeFormat } = useAppearance();
  const [sortKey, setSortKey] = useState<SortKey>("time");
  const [sortDir, setSortDir] = useState<"asc" | "desc">("asc");

  const toggleSort = (key: SortKey) => {
    if (sortKey === key) setSortDir((d) => (d === "asc" ? "desc" : "asc"));
    else {
      setSortKey(key);
      setSortDir("asc");
    }
  };

  const sorted = useMemo(() => {
    const dir = sortDir === "asc" ? 1 : -1;
    return items.slice().sort((a, b) => {
      switch (sortKey) {
        case "time":
          return ((a.scheduled_time ?? 0) - (b.scheduled_time ?? 0)) * dir;
        case "title":
          return a.title.localeCompare(b.title) * dir;
        case "repo":
          return (
            (reposById.get(a.repository_id)?.name ?? "").localeCompare(
              reposById.get(b.repository_id)?.name ?? "",
            ) * dir
          );
        case "status":
          return a.status.localeCompare(b.status) * dir;
        case "files":
          return (a.files.length - b.files.length) * dir;
        default:
          return 0;
      }
    });
  }, [items, reposById, sortKey, sortDir]);

  const sortIcon = (key: SortKey) =>
    sortKey !== key ? null : sortDir === "asc" ? (
      <ArrowUp className="inline size-3" aria-hidden="true" />
    ) : (
      <ArrowDown className="inline size-3" aria-hidden="true" />
    );

  return (
    <div className="min-h-0 flex-1 overflow-auto">
      <table className="w-full border-collapse text-left text-[12px]">
        <thead className="sticky top-0 z-10 border-b border-[var(--color-border-subtle)] bg-[var(--color-surface)] text-[11px] font-medium uppercase tracking-[0.06em] text-[var(--color-tertiary)]">
          <tr>
            <th className="px-3 py-2">
              <button
                type="button"
                onClick={() => toggleSort("time")}
                className="cursor-pointer hover:text-[var(--color-text)]"
              >
                Scheduled {sortIcon("time")}
              </button>
            </th>
            <th className="px-3 py-2">
              <button
                type="button"
                onClick={() => toggleSort("title")}
                className="cursor-pointer hover:text-[var(--color-text)]"
              >
                Commit message {sortIcon("title")}
              </button>
            </th>
            <th className="hidden px-3 py-2 md:table-cell">
              <button
                type="button"
                onClick={() => toggleSort("repo")}
                className="cursor-pointer hover:text-[var(--color-text)]"
              >
                Repository {sortIcon("repo")}
              </button>
            </th>
            <th className="hidden px-3 py-2 lg:table-cell">Branch</th>
            <th className="hidden px-3 py-2 sm:table-cell">
              <button
                type="button"
                onClick={() => toggleSort("files")}
                className="cursor-pointer hover:text-[var(--color-text)]"
              >
                Files {sortIcon("files")}
              </button>
            </th>
            <th className="hidden px-3 py-2 lg:table-cell">Operation</th>
            <th className="px-3 py-2">
              <button
                type="button"
                onClick={() => toggleSort("status")}
                className="cursor-pointer hover:text-[var(--color-text)]"
              >
                Status {sortIcon("status")}
              </button>
            </th>
          </tr>
        </thead>
        <tbody className="divide-y divide-[var(--color-border-subtle)]">
          {sorted.map((item) => {
            const active = item.id === selectedId;
            const repoName = reposById.get(item.repository_id)?.name ?? `#${item.repository_id}`;
            return (
              <tr
                key={item.id}
                onClick={() => onSelect(item.id)}
                className={cn(
                  "cursor-pointer transition-colors",
                  active ? "bg-[var(--color-selected)]" : "hover:bg-[var(--color-hover)]",
                )}
              >
                <td className="whitespace-nowrap px-3 py-2 font-[family-name:var(--font-mono)] text-[11px] text-[var(--color-secondary)] tabular-nums">
                  {item.scheduled_time
                    ? formatDateTime(item.scheduled_time, timeFormat)
                    : "Pending"}
                </td>
                <td
                  className="max-w-[320px] truncate px-3 py-2 font-medium text-[var(--color-text)]"
                  title={item.commit_message}
                >
                  {item.title}
                </td>
                <td className="hidden whitespace-nowrap px-3 py-2 text-[var(--color-secondary)] md:table-cell">
                  {repoName}
                </td>
                <td className="hidden whitespace-nowrap px-3 py-2 font-[family-name:var(--font-mono)] text-[11px] text-[var(--color-tertiary)] lg:table-cell">
                  {item.target_branch}
                </td>
                <td className="hidden whitespace-nowrap px-3 py-2 font-[family-name:var(--font-mono)] text-[11px] text-[var(--color-secondary)] tabular-nums sm:table-cell">
                  {item.files.length}
                </td>
                <td className="hidden whitespace-nowrap px-3 py-2 text-[11px] text-[var(--color-secondary)] lg:table-cell">
                  {formatDeliveryModeLabel(item.execution_mode)}
                </td>
                <td className="whitespace-nowrap px-3 py-2">
                  <Badge variant={statusTone(item.status)}>{formatStatusLabel(item.status)}</Badge>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      <div className="border-t border-[var(--color-border-subtle)] bg-[var(--color-workspace)] px-3 py-1.5 text-[11px] text-[var(--color-tertiary)]">
        Sorting the visual list does not change scheduled execution order.
      </div>
    </div>
  );
}
