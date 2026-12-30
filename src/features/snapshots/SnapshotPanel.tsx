import {
  AlertTriangle,
  Camera,
  GitCompareArrows,
  Loader2,
  RefreshCw,
  ShieldCheck,
} from "lucide-react";
import { lazy, Suspense, useCallback, useEffect, useRef, useState } from "react";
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
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "../../components/ui";
import {
  api,
  type FileDiff,
  type SnapshotComparison,
  type SnapshotState,
  type SnapshotStatus,
} from "../../lib/ipc";

const DiffViewer = lazy(() =>
  import("../diff-viewer/DiffViewer").then((m) => ({ default: m.DiffViewer })),
);

function formatFileModeLabel(mode: string): string {
  switch (mode) {
    case "100644":
      return "Regular file";
    case "100755":
      return "Executable";
    case "deleted":
      return "Deleted";
    default:
      return mode;
  }
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function stateBadge(state: SnapshotState): {
  label: string;
  variant: "neutral" | "info" | "success" | "warning" | "error";
} {
  switch (state) {
    case "captured":
      return { label: "Snapshot captured", variant: "success" };
    case "working_tree_changed":
      return { label: "Working tree changed", variant: "warning" };
    case "unavailable":
      return { label: "Snapshot unavailable", variant: "error" };
    case "corrupted":
      return { label: "Snapshot corrupted", variant: "error" };
    case "unsupported":
      return { label: "Unsupported content", variant: "warning" };
    default:
      return { label: "No snapshot", variant: "neutral" };
  }
}

function fileStateLabel(state: string): {
  label: string;
  variant: "neutral" | "info" | "success" | "warning" | "error";
} {
  switch (state) {
    case "matches":
      return { label: "Matches", variant: "success" };
    case "modified":
      return { label: "Changed on disk", variant: "warning" };
    case "missing_worktree":
      return { label: "Missing on disk", variant: "warning" };
    case "unexpected_worktree":
      return { label: "Recreated on disk", variant: "warning" };
    case "blob_missing":
      return { label: "Blob missing", variant: "error" };
    case "blob_corrupted":
      return { label: "Blob corrupted", variant: "error" };
    default:
      return { label: state.replaceAll("_", " "), variant: "neutral" };
  }
}

export function SnapshotPanel({
  itemId,
  canCapture,
  onStatusChange,
}: {
  itemId: number;
  canCapture: boolean;
  onStatusChange?: (state: SnapshotState) => void;
}) {
  const [status, setStatus] = useState<SnapshotStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [comparison, setComparison] = useState<SnapshotComparison | null>(null);
  const [selectedDiffPath, setSelectedDiffPath] = useState<string | null>(null);
  const [fileDiff, setFileDiff] = useState<FileDiff | null>(null);
  const [diffLoading, setDiffLoading] = useState(false);
  const [diffError, setDiffError] = useState<string | null>(null);
  const [confirmRevise, setConfirmRevise] = useState(false);
  const onStatusChangeRef = useRef(onStatusChange);
  onStatusChangeRef.current = onStatusChange;

  const load = useCallback(() => {
    setLoading(true);
    setError(null);
    api
      .getSnapshotStatus(itemId)
      .then((res) => {
        setStatus(res);
        onStatusChangeRef.current?.(res.state);
      })
      .catch((e) => setError(String(e)))
      .finally(() => setLoading(false));
  }, [itemId]);

  useEffect(() => {
    load();
  }, [load]);

  const handleCapture = async (revise: boolean) => {
    setBusy(true);
    setError(null);
    try {
      if (revise) await api.reviseDraftSnapshot(itemId);
      else await api.createDraftSnapshot(itemId);
      load();
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  };

  const handleCompare = async () => {
    setBusy(true);
    setError(null);
    setSelectedDiffPath(null);
    setFileDiff(null);
    setDiffError(null);
    try {
      const cmp = await api.compareSnapshotToWorktree(itemId);
      setComparison(cmp);
      const changed = cmp.files.find((f) => f.state !== "matches") ?? cmp.files[0];
      if (changed) {
        void loadFileDiff(changed.path);
      }
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  };

  const loadFileDiff = async (path: string) => {
    setSelectedDiffPath(path);
    setDiffLoading(true);
    setDiffError(null);
    try {
      const d = await api.diffSnapshotFile(itemId, path);
      setFileDiff(d);
    } catch (e) {
      setDiffError(String(e));
      setFileDiff(null);
    } finally {
      setDiffLoading(false);
    }
  };

  const badge = status ? stateBadge(status.state) : stateBadge("no_snapshot");
  const snap = status?.snapshot ?? null;

  return (
    <section
      aria-label="Immutable draft snapshot"
      className="space-y-2 rounded-[9px] border border-[var(--color-border-subtle)] bg-[var(--color-workspace)] p-3"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="inline-flex items-center gap-1.5 text-[11px] font-medium uppercase tracking-[0.06em] text-[var(--color-tertiary)]">
          <ShieldCheck className="size-3.5" aria-hidden="true" />
          Snapshot
        </span>
        {loading ? (
          <Loader2 className="size-3.5 animate-spin text-[var(--color-tertiary)]" />
        ) : (
          <Badge variant={badge.variant}>{badge.label}</Badge>
        )}
      </div>

      {snap ? (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 font-[family-name:var(--font-mono)] text-[11px] text-[var(--color-secondary)]">
          <span>rev {snap.revision}</span>
          {snap.base_head && <span>HEAD {snap.base_head.slice(0, 7)}</span>}
          <span>{snap.file_count} files</span>
          <span>{formatBytes(snap.total_bytes)}</span>
        </div>
      ) : (
        !loading && (
          <p className="text-[11px] leading-relaxed text-[var(--color-tertiary)]">
            No immutable snapshot captured. Live working-tree changes are checked via fingerprints
            only until a snapshot is captured.
          </p>
        )
      )}

      {status?.message && snap && status.state !== "captured" && (
        <p className="flex items-start gap-1.5 text-[11px] leading-relaxed text-[var(--color-warning)]">
          <AlertTriangle className="mt-0.5 size-3 shrink-0" aria-hidden="true" />
          <span>{status.message}</span>
        </p>
      )}

      {error && (
        <p
          role="alert"
          className="text-[11px] leading-relaxed text-[var(--color-error)] break-words"
        >
          {error}
        </p>
      )}

      <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
        {!snap && canCapture && (
          <Button
            variant="outline"
            size="sm"
            className="h-7 gap-1 px-2.5 text-[11px]"
            disabled={busy}
            onClick={() => void handleCapture(false)}
          >
            <Camera className="size-3" aria-hidden="true" />
            Capture snapshot
          </Button>
        )}
        {snap && (
          <>
            <Button
              variant="outline"
              size="sm"
              className="h-7 gap-1 px-2.5 text-[11px]"
              disabled={busy}
              onClick={() => void handleCompare()}
            >
              <GitCompareArrows className="size-3" aria-hidden="true" />
              Compare changes
            </Button>
            {canCapture && (
              <Button
                variant="ghost"
                size="sm"
                className="h-7 gap-1 px-2.5 text-[11px]"
                disabled={busy}
                onClick={() => setConfirmRevise(true)}
              >
                <RefreshCw className="size-3" aria-hidden="true" />
                Revise snapshot
              </Button>
            )}
          </>
        )}
      </div>

      {/* Snapshot vs Working Tree Comparison Dialog (with read-only DiffViewer) */}
      <Dialog
        open={comparison != null}
        onOpenChange={(o) => {
          if (!o) {
            setComparison(null);
            setSelectedDiffPath(null);
            setFileDiff(null);
          }
        }}
      >
        <DialogContent className="max-w-4xl">
          <DialogHeader>
            <DialogTitle>Snapshot vs. working tree</DialogTitle>
            <DialogDescription>
              Compares immutable snapshot rev {comparison?.snapshot.revision} directly against
              current files on disk (not Git index or HEAD).
            </DialogDescription>
          </DialogHeader>

          {comparison && (
            <div className="grid max-h-[60vh] min-h-[300px] grid-cols-1 gap-3 overflow-hidden md:grid-cols-[290px_minmax(0,1fr)]">
              <ul className="divide-y divide-[var(--color-border-subtle)] overflow-y-auto rounded-[8px] border border-[var(--color-border)] bg-[var(--color-workspace)]">
                {comparison.files.map((f) => {
                  const st = fileStateLabel(f.state);
                  const active = selectedDiffPath === f.path;
                  return (
                    <li key={f.path}>
                      <button
                        type="button"
                        title={f.path}
                        onClick={() => void loadFileDiff(f.path)}
                        className={`flex w-full flex-col gap-1 px-3 py-2.5 text-left transition-colors ${
                          active ? "bg-[var(--color-selected)]" : "hover:bg-[var(--color-hover)]"
                        }`}
                      >
                        <div className="flex items-start justify-between gap-2">
                          <span className="min-w-0 flex-1 truncate font-[family-name:var(--font-mono)] text-[11px] font-medium text-[var(--color-text)]">
                            {f.path.split("/").pop() ?? f.path}
                          </span>
                          <Badge variant={st.variant}>{st.label}</Badge>
                        </div>
                        <div className="truncate font-[family-name:var(--font-mono)] text-[10px] text-[var(--color-tertiary)]">
                          {f.path}
                        </div>
                        {f.original_path && (
                          <div
                            title={f.original_path}
                            className="truncate font-[family-name:var(--font-mono)] text-[10px] text-[var(--color-tertiary)]"
                          >
                            renamed from {f.original_path}
                          </div>
                        )}
                        <div className="font-[family-name:var(--font-mono)] text-[10px] text-[var(--color-tertiary)]">
                          {f.change_type} · {formatFileModeLabel(f.file_mode)} ·{" "}
                          {formatBytes(f.byte_size)}
                        </div>
                      </button>
                    </li>
                  );
                })}
              </ul>
              <div className="min-h-0 overflow-hidden rounded-[8px] border border-[var(--color-border)] bg-[var(--color-workspace)]">
                <Suspense
                  fallback={
                    <div className="flex h-full items-center justify-center p-6 text-[12px] text-[var(--color-tertiary)]">
                      Loading diff viewer…
                    </div>
                  }
                >
                  <DiffViewer
                    diff={fileDiff}
                    loading={diffLoading}
                    error={diffError}
                    selectedPath={selectedDiffPath}
                  />
                </Suspense>
              </div>
            </div>
          )}

          <DialogFooter>
            <Button variant="primary" size="sm" onClick={() => setComparison(null)}>
              Close
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Explicit Snapshot Revision Confirmation */}
      <AlertDialog open={confirmRevise} onOpenChange={setConfirmRevise}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Revise immutable snapshot?</AlertDialogTitle>
            <AlertDialogDescription>
              This creates snapshot revision {(snap?.revision ?? 0) + 1} from the current working
              tree and invalidates the prior content approval. Previous snapshot revisions remain
              protected until garbage collected.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                setConfirmRevise(false);
                void handleCapture(true);
              }}
            >
              Create revision {(snap?.revision ?? 0) + 1}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  );
}
