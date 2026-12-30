import { AlertTriangle, type LucideIcon } from "lucide-react";
import type * as React from "react";
import { cn } from "../../lib/utils";
import { Button } from "./button";

export function EmptyState({
  icon: Icon,
  title,
  hint,
  action,
  className,
}: {
  icon: LucideIcon;
  title: string;
  hint?: string;
  action?: React.ReactNode;
  className?: string;
}) {
  return (
    <div
      className={cn(
        "flex h-full flex-col items-center justify-center p-8 text-center select-none animate-fadeIn",
        className,
      )}
    >
      <div className="mx-auto flex max-w-[400px] flex-col items-center gap-3">
        <div className="mb-1 flex size-14 items-center justify-center rounded-[14px] border border-[var(--color-border)] bg-[var(--color-elevated)] text-[var(--color-secondary)] shadow-[var(--shadow-panel)]">
          <Icon aria-hidden="true" className="size-7" strokeWidth={1.6} />
        </div>
        <h2 className="text-[20px] leading-7 font-semibold tracking-[-0.015em] text-[var(--color-text)]">
          {title}
        </h2>
        {hint && <p className="text-[14px] leading-[22px] text-[var(--color-secondary)]">{hint}</p>}
        {action && <div className="pt-2">{action}</div>}
      </div>
    </div>
  );
}

export function LoadingState({
  label = "Loading…",
  rows = 5,
  className,
}: {
  label?: string;
  rows?: number;
  className?: string;
}) {
  const widths = ["w-3/5", "w-4/5", "w-2/5", "w-3/4", "w-1/2"];
  const keys = ["sk-1", "sk-2", "sk-3", "sk-4", "sk-5", "sk-6", "sk-7", "sk-8"];
  return (
    <output aria-live="polite" className={cn("flex flex-col gap-2 p-4", className)}>
      <span className="sr-only">{label}</span>
      {keys.slice(0, rows).map((key, i) => (
        <div
          key={key}
          className="flex items-center gap-3 rounded-[var(--radius-indicator)] px-2 py-2"
        >
          <div className="size-4 shrink-0 rounded-[var(--radius-indicator)] bg-[var(--color-hover)]" />
          <div
            className={cn(
              "h-3 rounded-[var(--radius-indicator)] bg-[var(--color-hover)]",
              widths[i % widths.length],
            )}
          />
        </div>
      ))}
    </output>
  );
}

export function ErrorState({
  title = "Something went wrong",
  message,
  onRetry,
  className,
}: {
  title?: string;
  message: string;
  onRetry?: () => void;
  className?: string;
}) {
  return (
    <div
      role="alert"
      className={cn(
        "flex h-full flex-col items-center justify-center p-8 text-center animate-fadeIn",
        className,
      )}
    >
      <div className="flex max-w-[400px] flex-col items-center gap-3">
        <AlertTriangle
          aria-hidden="true"
          className="size-8 text-[var(--color-error)]"
          strokeWidth={1.5}
        />
        <h2 className="text-[16px] leading-6 font-semibold text-[var(--color-text)]">{title}</h2>
        <p className="text-[13px] leading-[1.45] text-[var(--color-secondary)]">{message}</p>
        {onRetry && (
          <Button variant="default" size="sm" onClick={onRetry} className="mt-1">
            Retry
          </Button>
        )}
      </div>
    </div>
  );
}
