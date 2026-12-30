import { Group, Panel, Separator } from "react-resizable-panels";
import type * as React from "react";
import { cn } from "../../lib/utils";

export const ResizableGroup = Group;
export const ResizablePanel = Panel;

export function ResizableHandle({
  className,
  onDoubleClick,
  ...props
}: React.ComponentPropsWithoutRef<typeof Separator> & {
  onDoubleClick?: () => void;
}) {
  return (
    <Separator
      onDoubleClick={onDoubleClick}
      className={cn(
        "w-px shrink-0 bg-[var(--color-border-subtle)] transition-colors duration-[var(--duration-100)] hover:bg-[var(--color-border-strong)] focus-visible:outline-none data-[separator=active]:bg-[var(--color-focus)]",
        className,
      )}
      {...props}
    />
  );
}
