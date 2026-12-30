import type * as React from "react";
import { cn } from "../../lib/utils";

export function Mono({ children, className }: { children: React.ReactNode; className?: string }) {
  return (
    <span
      className={cn(
        "font-[family-name:var(--font-mono)] text-[var(--color-secondary)] tabular-nums",
        className,
      )}
    >
      {children}
    </span>
  );
}
