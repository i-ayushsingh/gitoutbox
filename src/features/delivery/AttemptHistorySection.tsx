import { AlertTriangle, CheckCircle2, History, Loader2, ShieldAlert } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  Badge,
  Button,
} from "../../components/ui";
import { api, type ExecutionAttempt, formatAppError } from "../../lib/ipc";
import { sanitizeDisplayText } from "../../lib/sanitizeDisplay";

function phaseBadge(phase: string): {
  label: string;
  variant: "neutral" | "info" | "success" | "warning" | "error";
} {
  switch (phase) {
    case "completed":
      return { label: "Completed", variant: "success" };
    case "committed":
      return { label: "Committed", variant: "info" };
    case "uncertain":
      return { label: "Needs recovery", variant: "error" };
    case "paused":
      return { label: "Paused", variant: "warning" };
    case "pushing":
      return { label: "Pushing", variant: "info" };
    case "committing":
      return { label: "Committing", variant: "info" };
    case "staging":
      return { label: "Staging", variant: "info" };
    case "preflight":
      return { label: "Preflight", variant: "info" };
    default:
      return { label: phase, variant: "neutral" };
  }
}

function formatPushOutcome(pushOutcome: string, resolutionSource?: string | null): string {
  if (resolutionSource === "manual_override" || pushOutcome === "manual_override") {
    return "Manual (unverified)";
  }
  if (resolutionSource === "remote_verified" || pushOutcome === "yes") {
    return "Verified on remote";
  }
  if (pushOutcome === "unknown") return "Unknown";
  return "Not pushed";
}

export function AttemptHistorySection({
  itemId,
  onAttemptsLoaded,
}: {
  itemId: number;
  onAttemptsLoaded?: (attempts: ExecutionAttempt[]) => void;
}) {
  const [attempts, setAttempts] = useState<ExecutionAttempt[]>([]);
  const onAttemptsLoadedRef = useRef(onAttemptsLoaded);
  useEffect(() => {
    onAttemptsLoadedRef.current = onAttemptsLoaded;
  }, [onAttemptsLoaded]);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [remoteNote, setRemoteNote] = useState<string | null>(null);
  const [remoteStatus, setRemoteStatus] = useState<Record<number, "present" | "unconfirmed">>({});
  const [overrideAcknowledged, setOverrideAcknowledged] = useState(false);
  const [overrideReason, setOverrideReason] = useState("");
  const [confirmAction, setConfirmAction] = useState<{
    attempt: ExecutionAttempt;
    resolution: "confirm_pushed" | "confirm_not_committed";
    title: string;
    description: string;
    requiresOverride?: boolean;
  } | null>(null);

  const load = useCallback(() => {
    setLoading(true);
    setError(null);
    api
      .getExecutionAttempts(itemId, undefined, 10)
      .then((res) => {
        setAttempts(res);
        onAttemptsLoadedRef.current?.(res);
      })
      .catch(() => {
        setAttempts([]);
        onAttemptsLoadedRef.current?.([]);
      })
      .finally(() => setLoading(false));
  }, [itemId]);

  useEffect(() => {
    load();
  }, [load]);

  const handleResolve = async (
    attemptId: number,
    resolution: string,
    hash?: string | null,
    manualOverride?: boolean,
    manualOverrideReason?: string,
  ) => {
    setBusyId(attemptId);
    setError(null);
    try {
      await api.resolveUncertainAttempt(
        attemptId,
        resolution,
        hash ?? undefined,
        manualOverride,
        manualOverrideReason,
      );
      load();
    } catch (e) {
      setError(formatAppError(e));
    } finally {
      setBusyId(null);
    }
  };

  const handleCheckRemote = async (attemptId: number) => {
    setBusyId(attemptId);
    setError(null);
    setRemoteNote(null);
    try {
      const res = await api.checkRemoteForItem(itemId);
      setRemoteStatus((prev) => ({
        ...prev,
        [attemptId]: res.status === "present" ? "present" : "unconfirmed",
      }));
      setRemoteNote(sanitizeDisplayText(res.detail));
      load();
    } catch (e) {
      setError(formatAppError(e));
    } finally {
      setBusyId(null);
    }
  };

  if (loading) {
    return (
      <div className="mt-5 border-t border-[var(--color-border-subtle)] pt-4 text-[11px] text-[var(--color-tertiary)]">
        <Loader2 className="mr-1.5 inline size-3 animate-spin" aria-hidden="true" />
        Loading execution history…
      </div>
    );
  }

  if (attempts.length === 0) return null;

  return (
    <div className="mt-5 border-t border-[var(--color-border-subtle)] pt-4">
      <div className="mb-2.5 flex items-center justify-between">
        <span className="inline-flex items-center gap-1.5 text-[12px] font-medium uppercase tracking-[0.06em] text-[var(--color-tertiary)]">
          <History className="size-3.5" aria-hidden="true" />
          Execution attempts
        </span>
        <span className="rounded-[var(--radius-badge)] bg-[var(--color-elevated)] px-1.5 py-0.5 text-[11px] leading-3 text-[var(--color-secondary)] tabular-nums">
          {attempts.length}
        </span>
      </div>

      {error && (
        <p role="alert" className="mb-2 text-[11px] text-[var(--color-error)] break-words">
          {error}
        </p>
      )}
      {remoteNote && (
        <p role="status" className="mb-2 text-[11px] text-[var(--color-secondary)] break-words">
          {remoteNote}
        </p>
      )}

      <ul className="space-y-2">
        {attempts.map((a) => {
          const st = phaseBadge(a.phase);
          const hasConfirmedCommit = a.commit_outcome === "yes" || Boolean(a.post_commit_head);
          const isManualOverride =
            a.resolution_source === "manual_override" ||
            a.push_outcome === "manual_override" ||
            a.recovery_hint === "manual_override";
          const isRemoteVerified =
            !isManualOverride &&
            (a.resolution_source === "remote_verified" ||
              a.recovery_hint === "remote_verified" ||
              remoteStatus[a.id] === "present");
          const isInconclusive = remoteStatus[a.id] === "unconfirmed";
          return (
            <li
              key={a.id}
              className="rounded-[8px] border border-[var(--color-border-subtle)] bg-[var(--color-workspace)] p-2.5 text-[11px]"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-[family-name:var(--font-mono)] text-[var(--color-secondary)]">
                  Attempt #{a.id}
                  {a.snapshot_revision ? ` · snap rev ${a.snapshot_revision}` : ""}
                </span>
                <div className="flex items-center gap-1">
                  {a.phase === "completed" && isManualOverride && (
                    <Badge variant="warning" data-testid={`attempt-manual-override-${a.id}`}>
                      Manually resolved
                    </Badge>
                  )}
                  {a.phase === "completed" && !isManualOverride && isRemoteVerified && (
                    <Badge variant="success" data-testid={`attempt-remote-verified-${a.id}`}>
                      Remote verified
                    </Badge>
                  )}
                  <Badge variant={st.variant}>{st.label}</Badge>
                </div>
              </div>
              <div className="mt-1 flex flex-wrap gap-x-3 gap-y-0.5 font-[family-name:var(--font-mono)] text-[10px] text-[var(--color-tertiary)]">
                <span>Commit: {a.commit_outcome}</span>
                <span>Pushed: {formatPushOutcome(a.push_outcome, a.resolution_source)}</span>
                {a.post_commit_head && <span>OID {a.post_commit_head.slice(0, 8)}</span>}
              </div>
              {a.sanitized_error && (
                <p className="mt-1.5 flex items-start gap-1 text-[var(--color-secondary)] break-words">
                  {a.phase === "uncertain" ? (
                    <ShieldAlert
                      className="mt-0.5 size-3 shrink-0 text-[var(--color-error)]"
                      aria-hidden="true"
                    />
                  ) : a.phase === "completed" ? (
                    <CheckCircle2
                      className="mt-0.5 size-3 shrink-0 text-[var(--color-success)]"
                      aria-hidden="true"
                    />
                  ) : (
                    <AlertTriangle
                      className="mt-0.5 size-3 shrink-0 text-[var(--color-warning)]"
                      aria-hidden="true"
                    />
                  )}
                  <span>{sanitizeDisplayText(a.sanitized_error)}</span>
                </p>
              )}
              {a.phase === "uncertain" && isInconclusive && (
                <p
                  role="status"
                  className="mt-1.5 rounded-[6px] border border-[color-mix(in_srgb,var(--color-warning)_32%,transparent)] bg-[color-mix(in_srgb,var(--color-warning)_8%,transparent)] px-2 py-1 text-[10px] text-[var(--color-warning)]"
                >
                  Remote verification was inconclusive. Do not recommit. Inspect the remote branch
                  directly before choosing Manual resolution.
                </p>
              )}
              {a.phase === "uncertain" && (
                <div className="mt-2 flex flex-wrap gap-1.5">
                  {/* Safety invariant (Phase 5J 2A): never allow downgrading a confirmed commit to no commit. */}
                  {!hasConfirmedCommit && (
                    <Button
                      variant="outline"
                      size="sm"
                      className="h-6 px-2 text-[10px]"
                      disabled={busyId === a.id}
                      onClick={() => {
                        setOverrideAcknowledged(false);
                        setOverrideReason("");
                        setConfirmAction({
                          attempt: a,
                          resolution: "confirm_not_committed",
                          title: "Confirm no commit was created?",
                          description:
                            "Only confirm this after checking `git log` in the repository and verifying HEAD did not advance with this draft's changes. Historical attempt evidence will be preserved.",
                        });
                      }}
                    >
                      Confirm no commit
                    </Button>
                  )}
                  {hasConfirmedCommit && a.post_commit_head && (
                    <>
                      <Button
                        variant="outline"
                        size="sm"
                        className="h-6 px-2 text-[10px]"
                        disabled={busyId === a.id}
                        onClick={() => void handleCheckRemote(a.id)}
                      >
                        Check remote
                      </Button>
                      <Button
                        variant="outline"
                        size="sm"
                        className="h-6 px-2 text-[10px]"
                        disabled={busyId === a.id}
                        onClick={() => {
                          setOverrideAcknowledged(false);
                          setOverrideReason("");
                          setConfirmAction({
                            attempt: a,
                            resolution: "confirm_pushed",
                            requiresOverride: !isRemoteVerified,
                            title: isRemoteVerified
                              ? "Complete remotely verified delivery?"
                              : "Resolve without remote verification?",
                            description: isRemoteVerified
                              ? `Remote verification confirmed commit ${a.post_commit_head?.slice(0, 10)}. This marks delivery complete without pushing again.`
                              : `Remote verification has NOT confirmed commit ${a.post_commit_head?.slice(0, 10)} on the remote branch. Marking this delivery resolved completes the local workflow without verifying the remote or triggering any commit or push.`,
                          });
                        }}
                      >
                        {isRemoteVerified ? "Complete delivery" : "Manual resolution…"}
                      </Button>
                    </>
                  )}
                  <Button
                    variant="ghost"
                    size="sm"
                    className="h-6 px-2 text-[10px]"
                    disabled={busyId === a.id}
                    onClick={() => void handleResolve(a.id, "dismiss", a.post_commit_head)}
                  >
                    Pause for review
                  </Button>
                </div>
              )}
            </li>
          );
        })}
      </ul>

      <AlertDialog
        open={confirmAction != null}
        onOpenChange={(o) => {
          if (!o) {
            setConfirmAction(null);
            setOverrideAcknowledged(false);
            setOverrideReason("");
          }
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{confirmAction?.title}</AlertDialogTitle>
            <AlertDialogDescription>{confirmAction?.description}</AlertDialogDescription>
          </AlertDialogHeader>
          {confirmAction?.requiresOverride && (
            <div className="space-y-3 px-1 py-2 text-[12px]">
              <label className="block space-y-1">
                <span className="text-[11px] font-medium text-[var(--color-secondary)]">
                  Audit reason (required, saved permanently in activity history)
                </span>
                <textarea
                  aria-label="Manual resolution reason"
                  value={overrideReason}
                  onChange={(e) => setOverrideReason(e.target.value)}
                  placeholder="e.g. Verified commit on remote host via web UI after VPN timeout"
                  rows={2}
                  className="w-full rounded-[7px] border border-[var(--color-border)] bg-[var(--color-workspace)] px-2.5 py-1.5 text-[12px] text-[var(--color-text)]"
                />
              </label>
              <label className="flex cursor-pointer items-start gap-2 text-[11px] text-[var(--color-secondary)]">
                <input
                  type="checkbox"
                  checked={overrideAcknowledged}
                  onChange={(e) => setOverrideAcknowledged(e.target.checked)}
                  className="mt-0.5"
                />
                <span>
                  I understand remote delivery is unconfirmed. This completes the local workflow as
                  a manual resolution and preserves the original attempt evidence.
                </span>
              </label>
            </div>
          )}
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              disabled={
                Boolean(confirmAction?.requiresOverride) &&
                (!overrideAcknowledged || overrideReason.trim().length < 3)
              }
              onClick={() => {
                if (!confirmAction) return;
                const { attempt, resolution, requiresOverride } = confirmAction;
                const reason = overrideReason.trim();
                setConfirmAction(null);
                setOverrideAcknowledged(false);
                setOverrideReason("");
                void handleResolve(
                  attempt.id,
                  resolution,
                  attempt.post_commit_head,
                  Boolean(requiresOverride),
                  requiresOverride ? reason : undefined,
                );
              }}
            >
              {confirmAction?.requiresOverride ? "Save manual resolution" : "Confirm resolution"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
