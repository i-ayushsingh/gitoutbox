import { CheckCircle2, Info, X } from "lucide-react";
import { useEffect } from "react";
import { IconButton } from "./button";

export interface FeedbackToastItem {
  id: number;
  message: string;
  tone?: "info" | "success";
}

export function FeedbackToastStack({
  items,
  onDismiss,
}: {
  items: FeedbackToastItem[];
  onDismiss: (id: number) => void;
}) {
  if (items.length === 0) return null;

  return (
    <div
      aria-live="polite"
      aria-atomic="false"
      className="pointer-events-none fixed bottom-10 right-4 z-50 flex max-w-[360px] flex-col gap-2"
    >
      {items.map((item) => (
        <ToastRow key={item.id} item={item} onDismiss={onDismiss} />
      ))}
    </div>
  );
}

function ToastRow({
  item,
  onDismiss,
}: {
  item: FeedbackToastItem;
  onDismiss: (id: number) => void;
}) {
  useEffect(() => {
    const t = setTimeout(() => onDismiss(item.id), 4000);
    return () => clearTimeout(t);
  }, [item.id, onDismiss]);

  const Icon = item.tone === "success" ? CheckCircle2 : Info;

  return (
    <div
      role="status"
      className="pointer-events-auto flex items-center gap-2 rounded-[9px] border border-[var(--color-border)] bg-[var(--color-elevated)] px-3 py-2 text-[12px] text-[var(--color-text)] shadow-[var(--shadow-inspector)]"
    >
      <Icon
        className={
          item.tone === "success"
            ? "size-3.5 shrink-0 text-[var(--color-success)]"
            : "size-3.5 shrink-0 text-[var(--color-accent)]"
        }
        aria-hidden="true"
      />
      <span className="min-w-0 flex-1">{item.message}</span>
      <IconButton
        label="Dismiss notification"
        size="icon-sm"
        className="size-5"
        onClick={() => onDismiss(item.id)}
      >
        <X className="size-3" aria-hidden="true" />
      </IconButton>
    </div>
  );
}
