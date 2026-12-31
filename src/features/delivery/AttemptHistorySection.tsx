import { AlertTriangle, CheckCircle2, History, Loader2, ShieldAlert } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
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
import { api, type ExecutionAttempt } from "../../lib/ipc";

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

export function AttemptHistorySection({ itemId }: { itemId: number }) {
  const [attempts, setAttempts] = useState<ExecutionAttempt[]>([]);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [remoteNote, setRemoteNote] = useState<string | null>(null);
  const [confirmAction, setConfirmAction] = useState<{
    attempt: ExecutionAttempt;
    resolution: "confirm_pushed" | "confirm_not_committed";
    title: string;
    description: string;
  } | null>(null);

  const load = useCallback(() => {
    setLoading(true);
    setError(null);
    api
      .getExecutionAttempts(itemId, undefined, 10)
      .then((res) => setAttempts(res))
      .catch(() => setAttempts([]))
      .finally(() => setLoading(false));
  }, [itemId]);

  useEffect(() => {
    load();
  }, [load]);

  const handleResolve = async (attemptId: number, resolution: string, hash?: string | null) => {
    setBusyId(attemptId);
    setError(null);
    try {
      await api.resolveUncertainAttempt(attemptId, resolution, hash ?? undefined);
      load();
    } catch (e) {
      setError(String(e));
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
      setRemoteNote(res.detail);
      load();
    } catch (e) {
      setError(String(e));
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
          return (
            <li
              key={a.id}
              className="rounded-[8px] border border-[var(--color-border-subtle)] bg-[var(--color-workspace)] p-2.5 text-[11px]"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="font-[family-name:var(--font-mono)] text-[var(--color-secondary)]">
                  Attempt #{a.id}
                  {a.snapshot_revision ? ` · snap rev ${a.snapshot_revision}` : ""}
                </span>
                <Badge variant={st.variant}>{st.label}</Badge>
              </div>
              <div className="mt-1 flex flex-wrap gap-x-3 gap-y-0.5 font-[family-name:var(--font-mono)] text-[10px] text-[var(--color-tertiary)]">
                <span>Commit: {a.commit_outcome}</span>
                <span>Pushed: {a.push_outcome}</span>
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
                  <span>{a.sanitized_error}</span>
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
                      onClick={() =>
                        setConfirmAction({
                          attempt: a,
                          resolution: "confirm_not_committed",
                          title: "Confirm no commit was created?",
                          description:
                            "Only confirm this after checking `git log` in the repository and verifying HEAD did not advance with this draft's changes. Historical attempt evidence will be preserved.",
                        })
                      }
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
                        onClick={() =>
                          setConfirmAction({
                            attempt: a,
                            resolution: "confirm_pushed",
                            title: "Confirm commit is on remote?",
                            description: `Only confirm after verifying commit ${a.post_commit_head?.slice(0, 10)} exists on the remote branch. This marks delivery complete without pushing again. Historical evidence is preserved.`,
                          })
                        }
                      >
                        Confirm pushed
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

      <AlertDialog open={confirmAction != null} onOpenChange={(o) => !o && setConfirmAction(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{confirmAction?.title}</AlertDialogTitle>
            <AlertDialogDescription>{confirmAction?.description}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                if (!confirmAction) return;
                const { attempt, resolution } = confirmAction;
                setConfirmAction(null);
                void handleResolve(attempt.id, resolution, attempt.post_commit_head);
              }}
            >
              Confirm resolution
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
