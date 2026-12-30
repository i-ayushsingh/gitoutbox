import {
  AlertTriangle,
  ArrowUpRight,
  CalendarClock,
  Check,
  Copy,
  FileCode2,
  FolderGit2,
  GitBranch,
  Hash,
  Layers,
  X,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { ChangeType, QueueItem, Repository } from "../../lib/ipc";
import { cn } from "../../lib/utils";
import { Badge, Button, IconButton, StatusIndicator, type StatusTone } from "../ui";

const CHANGE_BADGE: Record<ChangeType, { code: string; label: string; className: string }> = {
  modified: {
    code: "M",
    label: "Modified",
    className:
      "text-[var(--color-warning)] bg-[color-mix(in_srgb,var(--color-warning)_12%,transparent)]",
  },
  untracked: {
    code: "U",
    label: "Untracked",
    className:
      "text-[var(--color-untracked)] bg-[color-mix(in_srgb,var(--color-untracked)_12%,transparent)]",
  },
  deleted: {
    code: "D",
    label: "Deleted",
    className:
      "text-[var(--color-error)] bg-[color-mix(in_srgb,var(--color-error)_12%,transparent)]",
  },
  renamed: {
    code: "R",
    label: "Renamed",
    className: "text-[var(--color-info)] bg-[color-mix(in_srgb,var(--color-info)_12%,transparent)]",
  },
};

function formatMode(mode: string): string {
  switch (mode) {
    case "commit_only":
      return "Commit only";
    case "commit_and_push":
      return "Commit & push";
    case "push_at_end":
      return "Push at end";
    default:
      return mode.replaceAll("_", " ");
  }
}

function getTone(status: string): StatusTone {
  switch (status) {
    case "Paused":
      return "warning";
    case "Failed":
      return "error";
    case "Validating":
    case "Staging":
    case "Committing":
    case "Pushing":
      return "processing";
    case "Completed":
    case "Delivered":
      return "success";
    default:
      return "info";
  }
}

export function DeliveryInspector({
  item,
  repo,
  onClose,
  onOpenRepo,
  className,
}: {
  item: QueueItem;
  repo: Repository | null;
  onClose: () => void;
  onOpenRepo: (repoId: number) => void;
  className?: string;
}) {
  const [copiedField, setCopiedField] = useState<"path" | "hash" | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (timerRef.current) clearTimeout(timerRef.current);
    };
  }, []);

  const copyValue = (value: string, field: "path" | "hash") => {
    navigator.clipboard?.writeText(value).catch(() => {});
    setCopiedField(field);
    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = setTimeout(() => setCopiedField(null), 1500);
  };

  const lines = (item.commit_message || item.title || "Untitled commit").split("\n");
  const subject = lines[0];
  const body = lines.slice(1).join("\n").trim();

  const scheduledFull = item.scheduled_time
    ? new Date(item.scheduled_time * 1000).toLocaleString([], {
        weekday: "short",
        month: "short",
        day: "numeric",
        hour: "2-digit",
        minute: "2-digit",
      })
    : "Pending schedule";

  const tone = getTone(item.status);

  return (
    <aside
      aria-label="Delivery details"
      className={cn(
        "inspector-surface flex h-full min-h-0 flex-col overflow-hidden animate-inspectorEnter",
        className,
      )}
    >
      {/* Inspector Header */}
      <div className="flex shrink-0 items-center justify-between border-b border-[var(--color-border-subtle)] px-5 py-3.5">
        <span className="text-[12px] font-medium uppercase tracking-[0.06em] text-[var(--color-tertiary)]">
          Delivery details
        </span>
        <IconButton label="Close inspector" size="icon-sm" onClick={onClose}>
          <X aria-hidden="true" strokeWidth={1.75} />
        </IconButton>
      </div>

      {/* Scrollable Inspector Body */}
      <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
        <h2 className="text-[18px] leading-6 font-semibold tracking-[-0.015em] text-[var(--color-text)] break-words">
          {subject}
        </h2>

        {body && (
          <div className="mt-3 rounded-[var(--radius-control)] border border-[var(--color-border-subtle)] bg-[var(--color-workspace)] px-3 py-2.5 text-[13px] leading-[1.5] text-[var(--color-secondary)] whitespace-pre-wrap break-words">
            {body}
          </div>
        )}

        {/* Structured Property List (ChronoTask / Vetted inspired) */}
        <dl className="mt-5 flex flex-col gap-3 text-[13px]">
          <PropRow icon={<Layers aria-hidden="true" />} label="Status">
            <StatusIndicator tone={tone} label={item.status} />
          </PropRow>

          <PropRow icon={<FolderGit2 aria-hidden="true" />} label="Repository">
            <div className="flex min-w-0 items-center justify-end gap-1.5">
              <span className="truncate font-medium text-[var(--color-text)]" title={repo?.path}>
                {repo?.name ?? `Repository #${item.repository_id}`}
              </span>
              {repo && (
                <button
                  type="button"
                  aria-label="Copy repository path"
                  title={copiedField === "path" ? "Copied" : repo.path}
                  onClick={() => copyValue(repo.path, "path")}
                  className="inline-flex size-5 shrink-0 items-center justify-center rounded-[var(--radius-indicator)] text-[var(--color-tertiary)] hover:bg-[var(--color-hover)] hover:text-[var(--color-text)] cursor-pointer"
                >
                  {copiedField === "path" ? (
                    <Check className="size-3 text-[var(--color-success)]" aria-hidden="true" />
                  ) : (
                    <Copy className="size-3" aria-hidden="true" />
                  )}
                </button>
              )}
            </div>
          </PropRow>

          <PropRow icon={<GitBranch aria-hidden="true" />} label="Branch">
            <span
              title={item.target_branch}
              className="inline-flex max-w-[190px] items-center overflow-hidden rounded-[var(--radius-badge)] border border-[var(--color-border)] bg-[var(--color-elevated)] px-2 py-0.5 font-[family-name:var(--font-mono)] text-[12px] text-[var(--color-text)]"
            >
              <span className="truncate">{item.target_branch}</span>
            </span>
          </PropRow>

          <PropRow icon={<CalendarClock aria-hidden="true" />} label="Scheduled">
            <span className="font-[family-name:var(--font-mono)] text-[12px] text-[var(--color-text)] tabular-nums">
              {scheduledFull}
            </span>
          </PropRow>

          <PropRow icon={<ArrowUpRight aria-hidden="true" />} label="Mode">
            <Badge variant="default">{formatMode(item.execution_mode)}</Badge>
          </PropRow>

          {item.commit_hash && (
            <PropRow icon={<Hash aria-hidden="true" />} label="Commit">
              <div className="flex items-center gap-1.5">
                <span className="font-[family-name:var(--font-mono)] text-[12px] text-[var(--color-text)] tabular-nums">
                  {item.commit_hash.slice(0, 10)}
                </span>
                <button
                  type="button"
                  aria-label="Copy commit hash"
                  onClick={() => copyValue(item.commit_hash ?? "", "hash")}
                  className="inline-flex size-5 items-center justify-center rounded-[var(--radius-indicator)] text-[var(--color-tertiary)] hover:bg-[var(--color-hover)] hover:text-[var(--color-text)] cursor-pointer"
                >
                  {copiedField === "hash" ? (
                    <Check className="size-3 text-[var(--color-success)]" aria-hidden="true" />
                  ) : (
                    <Copy className="size-3" aria-hidden="true" />
                  )}
                </button>
              </div>
            </PropRow>
          )}
        </dl>

        {/* Recovery / Error Details */}
        {item.last_error && (
          <div
            role="alert"
            className="mt-5 rounded-[var(--radius-control)] border border-[color-mix(in_srgb,var(--color-warning)_32%,transparent)] bg-[color-mix(in_srgb,var(--color-warning)_8%,transparent)] p-3"
          >
            <div className="mb-1 flex items-center gap-1.5 text-[12px] font-semibold text-[var(--color-warning)]">
              <AlertTriangle className="size-3.5 shrink-0" aria-hidden="true" />
              <span>Recovery details</span>
            </div>
            <p className="text-[12px] leading-[1.5] text-[var(--color-text)] break-words">
              {item.last_error}
            </p>
          </div>
        )}

        {/* Included Files (bounded scrollable list) */}
        <div className="mt-5 border-t border-[var(--color-border-subtle)] pt-4">
          <div className="mb-2.5 flex items-center justify-between">
            <span className="inline-flex items-center gap-1.5 text-[12px] font-medium uppercase tracking-[0.06em] text-[var(--color-tertiary)]">
              <FileCode2 className="size-3.5" aria-hidden="true" />
              Included files
            </span>
            <span className="rounded-[var(--radius-badge)] bg-[var(--color-elevated)] px-1.5 py-0.5 text-[11px] leading-3 text-[var(--color-secondary)] tabular-nums">
              {item.files.length}
            </span>
          </div>

          {item.files.length === 0 ? (
            <p className="text-[12px] text-[var(--color-secondary)]">No files attached.</p>
          ) : (
            <ul className="max-h-56 divide-y divide-[var(--color-border-subtle)] overflow-y-auto rounded-[var(--radius-control)] border border-[var(--color-border-subtle)] bg-[var(--color-workspace)]">
              {item.files.map((f) => {
                const badge = CHANGE_BADGE[f.change_type] ?? CHANGE_BADGE.modified;
                return (
                  <li
                    key={`${f.change_type}:${f.original_path ?? ""}:${f.path}`}
                    className="flex items-center gap-2 px-2.5 py-2 text-[12px]"
                  >
                    <span
                      title={badge.label}
                      className={cn(
                        "inline-flex size-5 shrink-0 items-center justify-center rounded-[4px] font-[family-name:var(--font-mono)] text-[11px] font-semibold",
                        badge.className,
                      )}
                    >
                      {badge.code}
                    </span>
                    <div className="min-w-0 flex-1">
                      <div
                        className="truncate font-[family-name:var(--font-mono)] text-[12px] text-[var(--color-text)]"
                        title={f.path}
                      >
                        {f.path}
                      </div>
                      {f.original_path && (
                        <div
                          className="truncate font-[family-name:var(--font-mono)] text-[11px] text-[var(--color-secondary)]"
                          title={f.original_path}
                        >
                          from {f.original_path}
                        </div>
                      )}
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </div>

      {/* Inspector Footer — Only real supported navigation */}
      <div className="flex shrink-0 items-center justify-between gap-2 border-t border-[var(--color-border-subtle)] bg-[var(--color-sidebar-secondary)] px-5 py-3">
        <Button variant="ghost" size="sm" onClick={onClose}>
          Close
        </Button>
        <Button variant="primary" size="sm" onClick={() => onOpenRepo(item.repository_id)}>
          Open repository
          <ArrowUpRight aria-hidden="true" />
        </Button>
      </div>
    </aside>
  );
}

function PropRow({
  icon,
  label,
  children,
}: {
  icon: React.ReactNode;
  label: string;
  children: React.ReactNode;
}) {
  return (
    <div className="flex items-center justify-between gap-3">
      <dt className="inline-flex shrink-0 items-center gap-2 text-[var(--color-secondary)] [&_svg]:size-3.5 [&_svg]:text-[var(--color-tertiary)]">
        {icon}
        <span>{label}</span>
      </dt>
      <dd className="min-w-0 text-right">{children}</dd>
    </div>
  );
}
