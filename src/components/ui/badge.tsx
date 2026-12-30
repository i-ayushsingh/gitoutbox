import { cva, type VariantProps } from "class-variance-authority";
import type * as React from "react";
import { cn } from "../../lib/utils";

const badgeVariants = cva(
  "inline-flex shrink-0 items-center gap-1 rounded-[var(--radius-badge)] border px-1.5 py-0.5 text-[11px] leading-4 font-medium whitespace-nowrap tabular-nums",
  {
    variants: {
      variant: {
        default:
          "bg-[var(--color-elevated)] text-[var(--color-secondary)] border-[var(--color-border)]",
        neutral:
          "bg-[var(--color-elevated)] text-[var(--color-neutral)] border-[var(--color-border)]",
        ok: "bg-[color-mix(in_srgb,var(--color-success)_12%,transparent)] text-[var(--color-success)] border-[color-mix(in_srgb,var(--color-success)_28%,transparent)]",
        success:
          "bg-[color-mix(in_srgb,var(--color-success)_12%,transparent)] text-[var(--color-success)] border-[color-mix(in_srgb,var(--color-success)_28%,transparent)]",
        warn: "bg-[color-mix(in_srgb,var(--color-warning)_12%,transparent)] text-[var(--color-warning)] border-[color-mix(in_srgb,var(--color-warning)_28%,transparent)]",
        warning:
          "bg-[color-mix(in_srgb,var(--color-warning)_12%,transparent)] text-[var(--color-warning)] border-[color-mix(in_srgb,var(--color-warning)_28%,transparent)]",
        danger:
          "bg-[color-mix(in_srgb,var(--color-error)_12%,transparent)] text-[var(--color-error)] border-[color-mix(in_srgb,var(--color-error)_28%,transparent)]",
        error:
          "bg-[color-mix(in_srgb,var(--color-error)_12%,transparent)] text-[var(--color-error)] border-[color-mix(in_srgb,var(--color-error)_28%,transparent)]",
        accent:
          "bg-[color-mix(in_srgb,var(--color-brand)_14%,transparent)] text-[var(--color-accent)] border-[color-mix(in_srgb,var(--color-brand)_30%,transparent)]",
        info: "bg-[color-mix(in_srgb,var(--color-info)_12%,transparent)] text-[var(--color-info)] border-[color-mix(in_srgb,var(--color-info)_28%,transparent)]",
        processing:
          "bg-[color-mix(in_srgb,var(--color-processing)_12%,transparent)] text-[var(--color-processing)] border-[color-mix(in_srgb,var(--color-processing)_28%,transparent)]",
        untracked:
          "bg-[color-mix(in_srgb,var(--color-untracked)_12%,transparent)] text-[var(--color-untracked)] border-[color-mix(in_srgb,var(--color-untracked)_28%,transparent)]",
        conflict:
          "bg-[color-mix(in_srgb,var(--color-conflict)_12%,transparent)] text-[var(--color-conflict)] border-[color-mix(in_srgb,var(--color-conflict)_28%,transparent)]",
        faint: "bg-transparent text-[var(--color-tertiary)] border-[var(--color-border-subtle)]",
      },
    },
    defaultVariants: {
      variant: "default",
    },
  },
);

export interface BadgeProps
  extends React.HTMLAttributes<HTMLSpanElement>,
    VariantProps<typeof badgeVariants> {}

export function Badge({ className, variant, ...props }: BadgeProps) {
  return <span className={cn(badgeVariants({ variant }), className)} {...props} />;
}

export type StatusTone = "success" | "warning" | "error" | "info" | "processing" | "neutral";

const TONE_DOT: Record<StatusTone, string> = {
  success: "bg-[var(--color-success)]",
  warning: "bg-[var(--color-warning)]",
  error: "bg-[var(--color-error)]",
  info: "bg-[var(--color-info)]",
  processing: "bg-[var(--color-processing)]",
  neutral: "bg-[var(--color-neutral)]",
};

export function StatusIndicator({
  tone = "neutral",
  label,
  className,
}: {
  tone?: StatusTone;
  label: string;
  className?: string;
}) {
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1.5 text-[12px] leading-[18px] text-[var(--color-text)] whitespace-nowrap",
        className,
      )}
    >
      <span
        aria-hidden="true"
        className={cn("inline-block size-2 shrink-0 rounded-full", TONE_DOT[tone])}
      />
      <span>{label}</span>
    </span>
  );
}

export function KeyboardShortcut({ keys, className }: { keys: string; className?: string }) {
  return (
    <kbd
      className={cn(
        "inline-flex items-center rounded-[var(--radius-indicator)] border border-[var(--color-border)] bg-[var(--color-elevated)] px-1.5 py-0.5 font-[family-name:var(--font-mono)] text-[10px] leading-3 text-[var(--color-secondary)] tabular-nums",
        className,
      )}
    >
      {keys}
    </kbd>
  );
}
