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
import { useCallback, useEffect, useRef, useState } from "react";
import { useAppearance } from "../../design-system/themes/themeEngine";
import { AttemptHistorySection } from "../../features/delivery/AttemptHistorySection";
import {
  formatDateTime,
  formatDeliveryModeLabel,
  formatStatusLabel,
} from "../../features/scheduling/scheduleUtils";
import {
  api,
  type ChangeType,
  type ExecutionAttempt,
  type QueueItem,
  type Repository,
} from "../../lib/ipc";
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
  const { timeFormat } = useAppearance();
  const [copiedField, setCopiedField] = useState<"path" | "hash" | null>(null);
  const [remoteChecking, setRemoteChecking] = useState(false);
  const [remoteResultState, setRemoteResultState] = useState<{
    itemId: number;
    status: string;
    detail: string;
  } | null>(null);
  const [itemAttempts, setItemAttempts] = useState<{ itemId: number; rows: ExecutionAttempt[] }>({
    itemId: item.id,
    rows: [],
  });
  const remoteResult = remoteResultState?.itemId === item.id ? remoteResultState : null;
  const relevantAttempts = itemAttempts.itemId === item.id ? itemAttempts.rows : [];
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const handleAttemptsLoaded = useCallback(
    (rows: ExecutionAttempt[]) => setItemAttempts({ itemId: item.id, rows }),
    [item.id],
  );

  const handleCheckRemote = async () => {
    const targetId = item.id;
    setRemoteChecking(true);
    setRemoteResultState(null);
    try {
      const res = await api.checkRemoteForItem(targetId);
      setRemoteResultState({ itemId: targetId, status: res.status, detail: res.detail });
    } catch (e) {
      setRemoteResultState({ itemId: targetId, status: "error", detail: String(e) });
    } finally {
      setRemoteChecking(false);
    }
  };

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
    ? formatDateTime(item.scheduled_time, timeFormat)
    : "Pending schedule";

  const tone = getTone(item.status);
  const statusLabel = formatStatusLabel(item.status);
  const isPushPending = item.status === "PushPending";
  const hasCommit = Boolean(item.commit_hash);
  // Match relevant attempt by commit OID first (never let an unrelated historical attempt override current state).
  const matchingAttempt = hasCommit
    ? (relevantAttempts.find((a) => a.post_commit_head === item.commit_hash) ??
      relevantAttempts[0] ??
      null)
    : null;
  const pushedOutcomeText =
    matchingAttempt?.resolution_source === "manual_override" ||
    matchingAttempt?.push_outcome === "manual_override"
      ? "Manually resolved (remote unverified)"
      : matchingAttempt?.resolution_source === "remote_verified"
        ? "Verified on remote"
        : matchingAttempt?.push_outcome === "unknown"
          ? "Unknown — verify remote before retrying"
          : item.status === "Completed" || item.status === "Delivered"
            ? hasCommit
              ? "Local workflow completed (remote origin unrecorded)"
              : "Completed"
            : isPushPending
              ? "Unknown — verify remote or retry push"
              : item.status === "Failed" && hasCommit
                ? "Unknown — check remote before retrying"
                : matchingAttempt?.push_outcome === "yes"
                  ? "Yes (see attempt history)"
                  : "Not pushed";
  const safeNextStep = isPushPending
    ? "Commit already exists locally. Open the repository to check remote state or retry push without re-committing."
    : hasCommit
      ? "Open the repository to verify whether the commit reached the remote before retrying."
      : "Review the repository state and error message before retrying.";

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
            <StatusIndicator tone={tone} label={statusLabel} />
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
            <Badge variant="default">{formatDeliveryModeLabel(item.execution_mode)}</Badge>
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

        {/* Structured Recovery / Status Explanation (Phase 4G.6) */}
        {(item.last_error || item.status === "Paused" || item.status === "PushPending") && (
          <div
            role="alert"
            className="mt-5 space-y-2 rounded-[var(--radius-control)] border border-[color-mix(in_srgb,var(--color-warning)_32%,transparent)] bg-[color-mix(in_srgb,var(--color-warning)_8%,transparent)] p-3"
          >
            <div className="flex items-center gap-1.5 text-[12px] font-semibold text-[var(--color-warning)]">
              <AlertTriangle className="size-3.5 shrink-0" aria-hidden="true" />
              <span>
                {item.status === "PushPending" ? "Push pending recovery" : "Recovery details"}
              </span>
            </div>
            {item.last_error && (
              <p className="text-[12px] leading-[1.5] text-[var(--color-text)] break-words">
                {item.last_error}
              </p>
            )}
            <dl className="grid grid-cols-[110px_minmax(0,1fr)] gap-y-1 border-t border-[color-mix(in_srgb,var(--color-warning)_20%,transparent)] pt-2 text-[11px]">
              <dt className="text-[var(--color-tertiary)]">Commit created</dt>
              <dd className="font-medium text-[var(--color-text)]">
                {item.commit_hash
                  ? `Yes (${item.commit_hash.slice(0, 8)})`
                  : "No / check repository"}
              </dd>
              <dt className="text-[var(--color-tertiary)]">Pushed to remote</dt>
              <dd className="font-medium text-[var(--color-text)]">{pushedOutcomeText}</dd>
              <dt className="text-[var(--color-tertiary)]">Safe next step</dt>
              <dd className="text-[var(--color-secondary)]">{safeNextStep}</dd>
            </dl>
            {hasCommit && (
              <div className="space-y-1.5 border-t border-[color-mix(in_srgb,var(--color-warning)_20%,transparent)] pt-2">
                <Button
                  variant="outline"
                  size="sm"
                  className="h-7 px-2.5 text-[11px]"
                  disabled={remoteChecking}
                  onClick={() => void handleCheckRemote()}
                >
                  {remoteChecking ? "Checking remote…" : "Check remote"}
                </Button>
                {remoteResult && (
                  <p
                    role="status"
                    className={cn(
                      "text-[11px] leading-snug",
                      remoteResult.status === "present"
                        ? "text-[var(--color-success)]"
                        : "text-[var(--color-warning)]",
                    )}
                  >
                    {remoteResult.detail}
                  </p>
                )}
              </div>
            )}
          </div>
        )}

        {/* Execution Attempt History & Uncertain Recovery (Phase 5E) */}
        <AttemptHistorySection itemId={item.id} onAttemptsLoaded={handleAttemptsLoaded} />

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
