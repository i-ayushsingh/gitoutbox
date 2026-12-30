import { AlertTriangle, Clock, GitBranch, Pause, Play } from "lucide-react";
import { useAppearance } from "../../design-system/themes/themeEngine";
import { formatShortTime } from "../../features/scheduling/scheduleUtils";
import { cn } from "../../lib/utils";
import { Tooltip, TooltipContent, TooltipTrigger } from "../ui";

export function StatusBar({
  schedulerPaused,
  schedulerBusy = false,
  onToggleScheduler,
  activeRepoName,
  activeBranch,
  pendingCount,
  pausedCount,
  nextScheduledTime,
  onReviewPaused,
}: {
  schedulerPaused: boolean;
  schedulerBusy?: boolean;
  onToggleScheduler: () => void;
  activeRepoName: string | null;
  activeBranch: string | null;
  pendingCount: number;
  pausedCount: number;
  nextScheduledTime: number | null;
  onReviewPaused: () => void;
}) {
  const { timeFormat } = useAppearance();
  const nextLabel = nextScheduledTime ? formatShortTime(nextScheduledTime, timeFormat) : null;

  const attentionLabel = pausedCount === 1 ? "1 needs attention" : `${pausedCount} need attention`;

  return (
    <footer className="flex h-[var(--shell-status-height)] shrink-0 items-center justify-between gap-4 border-t border-[var(--color-border-subtle)] bg-[var(--color-sidebar)] px-3 text-[12px] leading-4 text-[var(--color-secondary)] select-none">
      <div className="flex min-w-0 items-center gap-3">
        <Tooltip>
          <TooltipTrigger asChild>
            <button
              type="button"
              disabled={schedulerBusy}
              onClick={onToggleScheduler}
              aria-label={schedulerPaused ? "Resume scheduler" : "Pause scheduler"}
              className={cn(
                "inline-flex h-6 items-center gap-1.5 rounded-[var(--radius-indicator)] px-2 font-medium transition-colors duration-[var(--duration-120)] hover:bg-[var(--color-hover)] hover:text-[var(--color-text)] disabled:opacity-60 cursor-pointer whitespace-nowrap",
                schedulerPaused ? "text-[var(--color-warning)]" : "text-[var(--color-success)]",
              )}
            >
              {schedulerPaused ? (
                <Pause className="size-3.5 shrink-0" aria-hidden="true" strokeWidth={2} />
              ) : (
                <Play className="size-3.5 shrink-0" aria-hidden="true" strokeWidth={2} />
              )}
              <span>{schedulerPaused ? "Scheduler paused" : "Scheduler running"}</span>
            </button>
          </TooltipTrigger>
          <TooltipContent side="top">
            {schedulerPaused
              ? "Click to resume local scheduled execution"
              : "Click to pause local scheduled execution"}
          </TooltipContent>
        </Tooltip>

        {pausedCount > 0 && (
          <button
            type="button"
            onClick={onReviewPaused}
            className="inline-flex h-6 items-center gap-1.5 rounded-[var(--radius-indicator)] border border-[color-mix(in_srgb,var(--color-warning)_28%,transparent)] bg-[color-mix(in_srgb,var(--color-warning)_10%,transparent)] px-2 font-medium text-[var(--color-warning)] transition-colors duration-[var(--duration-120)] hover:bg-[color-mix(in_srgb,var(--color-warning)_16%,transparent)] cursor-pointer whitespace-nowrap tabular-nums"
          >
            <AlertTriangle className="size-3 shrink-0" aria-hidden="true" strokeWidth={2} />
            <span>{attentionLabel}</span>
          </button>
        )}

        {activeRepoName && (
          <span className="hidden sm:inline-flex min-w-0 items-center gap-2 border-l border-[var(--color-border)] pl-3 text-[var(--color-secondary)]">
            <span className="truncate max-w-[180px] text-[var(--color-text)] font-medium">
              {activeRepoName}
            </span>
            {activeBranch && (
              <span className="inline-flex items-center gap-1 truncate max-w-[160px] font-[family-name:var(--font-mono)] text-[12px] text-[var(--color-secondary)]">
                <GitBranch className="size-3 shrink-0" aria-hidden="true" />
                {activeBranch}
              </span>
            )}
          </span>
        )}
      </div>

      <div className="flex shrink-0 items-center gap-3 tabular-nums">
        <span className="text-[var(--color-secondary)] whitespace-nowrap">
          {pendingCount} scheduled
        </span>
        {nextLabel && (
          <span className="hidden sm:inline-flex items-center gap-1.5 border-l border-[var(--color-border)] pl-3 text-[var(--color-secondary)] whitespace-nowrap">
            <Clock
              className="size-3.5 shrink-0 text-[var(--color-tertiary)]"
              aria-hidden="true"
              strokeWidth={1.75}
            />
            <span>Next delivery {nextLabel}</span>
          </span>
        )}
      </div>
    </footer>
  );
}
