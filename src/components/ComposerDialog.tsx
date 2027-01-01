import { AlertTriangle, ArrowRight, Eye, GitBranch, Loader2, Trash2, X } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { CommitMessageEditor, DirtyConfirmDialog } from "../features/composer/CommitMessageEditor";
import {
  assembleCommitMessage,
  createMessageDraftFromRaw,
  emptyMessageDraft,
  isMessageDraftDirty,
  type MessageDraft,
  validateCommitMessage,
} from "../features/composer/commitMessage";
import type { QueueItem, QueueItemFile, Template } from "../lib/ipc";
import { expandTemplate } from "../lib/templates";
import { cn } from "../lib/utils";
import { Badge, Button, IconButton } from "./ui";

export interface ComposerTarget {
  files: QueueItemFile[];
  existing: QueueItem | null;
  /** Optional pre-filled commit message for Duplicate Draft (creates a new draft). */
  initialCommitMessage?: string;
  /** Optional target branch override for Duplicate Draft. */
  initialBranch?: string;
  /** Optional paths currently owned by another active draft/scheduled item. */
  conflictingPaths?: string[];
  /** Label hint shown as a subtle badge when duplicating an existing draft. */
  isDuplicate?: boolean;
}

const CHANGE_BADGE: Record<QueueItemFile["change_type"], string> = {
  modified: "M",
  untracked: "U",
  deleted: "D",
  renamed: "R",
};

const CHANGE_COLOR: Record<QueueItemFile["change_type"], string> = {
  modified: "text-[var(--color-warning)]",
  untracked: "text-[var(--color-success)]",
  deleted: "text-[var(--color-error)]",
  renamed: "text-[var(--color-info)]",
};

export function ComposerDialog({
  open,
  target,
  repoName,
  branch,
  templates,
  overlay = false,
  exiting = false,
  onClose,
  onSave,
  onInspectFile,
  onNavigateToTemplates,
  onDirtyChange,
}: {
  open: boolean;
  target: ComposerTarget | null;
  repoName: string;
  branch: string;
  templates: Template[];
  /** Renders as slide-over overlay on narrow viewports, inline side panel on wide workspaces. */
  overlay?: boolean;
  exiting?: boolean;
  onClose: () => void;
  onSave: (
    id: number | null,
    commitMessage: string,
    files: QueueItemFile[],
  ) => Promise<void> | void;
  onInspectFile?: (path: string) => void;
  onNavigateToTemplates?: () => void;
  onDirtyChange?: (dirty: boolean) => void;
}) {
  const existing = target?.existing ?? null;
  const [files, setFiles] = useState<QueueItemFile[]>([]);
  const [messageDraft, setMessageDraft] = useState<MessageDraft>(() => emptyMessageDraft());
  const initialDraftRef = useRef<MessageDraft>(emptyMessageDraft());
  const initialFilesRef = useRef<QueueItemFile[]>([]);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const savingRef = useRef(false);

  // Initialize cleanly whenever a new target opens.
  useEffect(() => {
    if (!open || !target) return;
    const initDraft = target.existing
      ? createMessageDraftFromRaw(target.existing.commit_message)
      : target.initialCommitMessage
        ? createMessageDraftFromRaw(target.initialCommitMessage)
        : emptyMessageDraft();
    const initFiles = [...target.files];
    initialDraftRef.current = initDraft;
    initialFilesRef.current = initFiles;
    setMessageDraft(initDraft);
    setFiles(initFiles);
    setSaving(false);
    savingRef.current = false;
    setSaveError(null);
    setConfirmDiscard(false);
  }, [open, target]);

  const filesDirty = useMemo(() => {
    const a = initialFilesRef.current.map((f) => f.path).sort();
    const b = files.map((f) => f.path).sort();
    if (a.length !== b.length) return true;
    return a.some((p, idx) => p !== b[idx]);
  }, [files]);

  const isDirty = useMemo(
    () => open && (filesDirty || isMessageDraftDirty(messageDraft, initialDraftRef.current)),
    [open, filesDirty, messageDraft],
  );

  useEffect(() => {
    onDirtyChange?.(isDirty);
    return () => onDirtyChange?.(false);
  }, [isDirty, onDirtyChange]);

  const effectiveBranch = target?.initialBranch || branch || "main";
  const rawMessage = useMemo(() => assembleCommitMessage(messageDraft), [messageDraft]);
  const expandedMessage = useMemo(
    () =>
      expandTemplate(
        rawMessage,
        files.map((f) => ({ path: f.path })),
        { repo: repoName, branch: effectiveBranch },
      ),
    [rawMessage, files, repoName, effectiveBranch],
  );
  const validation = useMemo(
    () => validateCommitMessage(messageDraft, expandedMessage, files.length),
    [messageDraft, expandedMessage, files.length],
  );

  const conflictSet = useMemo(
    () => new Set(target?.conflictingPaths ?? []),
    [target?.conflictingPaths],
  );
  const remainingConflicts = useMemo(
    () => files.filter((f) => conflictSet.has(f.path)),
    [files, conflictSet],
  );
  const canSave =
    validation.errors.length === 0 &&
    remainingConflicts.length === 0 &&
    !saving &&
    Boolean(expandedMessage.trim());

  const requestClose = useCallback(() => {
    if (savingRef.current) return;
    if (isDirty) {
      setConfirmDiscard(true);
      return;
    }
    onClose();
  }, [isDirty, onClose]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !confirmDiscard) {
        e.stopPropagation();
        requestClose();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, confirmDiscard, requestClose]);

  const handleSave = async () => {
    if (!canSave || savingRef.current) return;
    savingRef.current = true;
    setSaving(true);
    setSaveError(null);
    try {
      await onSave(existing?.id ?? null, expandedMessage.trim(), files);
      setConfirmDiscard(false);
      onClose();
    } catch (e) {
      setSaveError(String(e));
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };

  const removeFile = (path: string) => {
    setFiles((prev) => prev.filter((f) => f.path !== path));
  };

  if (!open || !target) return null;

  const panelBody = (
    <aside
      aria-label={existing ? "Edit draft commit" : "New draft commit"}
      className={cn(
        "flex h-full min-h-0 flex-col bg-[var(--color-inspector)] text-[var(--color-text)]",
        overlay
          ? "w-full max-w-[440px] border-l border-[var(--color-border)] shadow-[var(--shadow-inspector)]"
          : "w-full rounded-[var(--radius-inspector)] border border-[var(--color-border)] shadow-[var(--shadow-panel)]",
      )}
    >
      {/* Header */}
      <div className="flex shrink-0 items-start justify-between gap-2 border-b border-[var(--color-border-subtle)] px-4 py-3">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <h2 className="truncate text-[16px] font-semibold tracking-[-0.01em] text-[var(--color-text)]">
              {existing ? "Edit draft" : target.isDuplicate ? "Duplicate draft" : "Create draft"}
            </h2>
            <Badge variant="neutral" className="shrink-0 tabular-nums">
              {files.length} {files.length === 1 ? "file" : "files"}
            </Badge>
            {target.isDuplicate && <Badge variant="info">New copy</Badge>}
          </div>
          {remainingConflicts.length > 0 && (
            <p
              role="alert"
              className="mt-1.5 flex items-start gap-1.5 rounded-[6px] border border-[color-mix(in_srgb,var(--color-warning)_35%,transparent)] bg-[color-mix(in_srgb,var(--color-warning)_10%,transparent)] px-2.5 py-1.5 text-[11px] text-[var(--color-warning)]"
            >
              <AlertTriangle className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
              <span>
                {remainingConflicts.length} file{remainingConflicts.length === 1 ? " is" : "s are"}{" "}
                already assigned to another active draft or scheduled item. Remove conflicting files
                before saving: {remainingConflicts.map((f) => f.path).join(", ")}
              </span>
            </p>
          )}
          <div className="mt-1 flex items-center gap-2 text-[12px] text-[var(--color-secondary)]">
            <span className="truncate">{repoName}</span>
            <span className="text-[var(--color-border-strong)]">·</span>
            <span className="inline-flex min-w-0 items-center gap-1 font-[family-name:var(--font-mono)] text-[11px]">
              <GitBranch className="size-3 shrink-0" aria-hidden="true" />
              <span className="truncate">{effectiveBranch}</span>
            </span>
          </div>
        </div>
        <IconButton label="Close composer" size="icon-sm" onClick={requestClose}>
          <X aria-hidden="true" />
        </IconButton>
      </div>

      {/* Scrollable Body */}
      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-4 py-3.5">
        <CommitMessageEditor
          value={messageDraft}
          onChange={setMessageDraft}
          files={files}
          repoName={repoName}
          branch={effectiveBranch}
          templates={templates}
          onNavigateToTemplates={onNavigateToTemplates}
          compact
          autoFocusTitle
        />

        {/* Included Files Review */}
        <div>
          <div className="mb-1.5 flex items-center justify-between">
            <span className="text-[12px] font-medium text-[var(--color-secondary)]">
              Included files ({files.length})
            </span>
            {filesDirty && (
              <button
                type="button"
                onClick={() => setFiles([...initialFilesRef.current])}
                className="cursor-pointer text-[11px] text-[var(--color-accent)] hover:underline"
              >
                Restore removed
              </button>
            )}
          </div>
          {files.length === 0 ? (
            <div className="rounded-[9px] border border-dashed border-[var(--color-border)] bg-[var(--color-workspace)] px-3 py-4 text-center text-[12px] text-[var(--color-secondary)]">
              No files remain in this draft. Saving is disabled until at least one file is included.
            </div>
          ) : (
            <ul className="divide-y divide-[var(--color-border-subtle)] overflow-hidden rounded-[9px] border border-[var(--color-border-subtle)] bg-[var(--color-surface)]">
              {files.map((f) => {
                const slash = f.path.lastIndexOf("/");
                const dir = slash >= 0 ? f.path.slice(0, slash) : "";
                const name = slash >= 0 ? f.path.slice(slash + 1) : f.path;
                return (
                  <li
                    key={f.path}
                    className="group flex items-center gap-2 px-2.5 py-2 hover:bg-[var(--color-hover)]"
                  >
                    <span
                      className={cn(
                        "w-3.5 shrink-0 text-center font-[family-name:var(--font-mono)] text-[11px] font-semibold",
                        CHANGE_COLOR[f.change_type],
                      )}
                      title={f.change_type}
                    >
                      {CHANGE_BADGE[f.change_type]}
                    </span>
                    <div className="min-w-0 flex-1">
                      <div className="truncate font-[family-name:var(--font-mono)] text-[12px] text-[var(--color-text)]">
                        {name}
                      </div>
                      {f.original_path ? (
                        <div className="flex items-center gap-1 truncate font-[family-name:var(--font-mono)] text-[10px] text-[var(--color-tertiary)]">
                          <span className="truncate">{f.original_path}</span>
                          <ArrowRight className="size-2.5 shrink-0" aria-hidden="true" />
                          <span className="truncate">{f.path}</span>
                        </div>
                      ) : dir ? (
                        <div className="truncate font-[family-name:var(--font-mono)] text-[10px] text-[var(--color-tertiary)]">
                          {dir}
                        </div>
                      ) : null}
                    </div>
                    <div className="flex shrink-0 items-center gap-0.5">
                      {onInspectFile && (
                        <IconButton
                          label={`Inspect ${f.path}`}
                          size="icon-sm"
                          className="size-6 opacity-70 hover:opacity-100"
                          onClick={() => onInspectFile(f.path)}
                        >
                          <Eye className="size-3.5" aria-hidden="true" />
                        </IconButton>
                      )}
                      <IconButton
                        label={`Remove ${f.path} from draft`}
                        size="icon-sm"
                        className="size-6 opacity-70 hover:text-[var(--color-error)] hover:opacity-100"
                        onClick={() => removeFile(f.path)}
                      >
                        <Trash2 className="size-3.5" aria-hidden="true" />
                      </IconButton>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </div>

        {saveError && (
          <div
            role="alert"
            className="flex items-start gap-2 rounded-[8px] border border-[color-mix(in_srgb,var(--color-error)_35%,transparent)] bg-[color-mix(in_srgb,var(--color-error)_10%,var(--color-surface))] px-3 py-2 text-[12px] text-[var(--color-error)]"
          >
            <AlertTriangle className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
            <span>Failed to save draft: {saveError}</span>
          </div>
        )}

        <p className="text-[11px] leading-relaxed text-[var(--color-tertiary)]">
          Saving a draft only records your message and file list locally. It will not stage, commit,
          push, switch branches, or schedule delivery.
        </p>
      </div>

      {/* Sticky Footer */}
      <div className="flex shrink-0 items-center justify-between gap-2 border-t border-[var(--color-border-subtle)] bg-[var(--color-surface)] px-4 py-3">
        <Button variant="ghost" size="sm" onClick={requestClose} disabled={saving}>
          Cancel
        </Button>
        <Button variant="primary" size="sm" onClick={handleSave} disabled={!canSave}>
          {saving ? (
            <>
              <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
              Saving…
            </>
          ) : existing ? (
            "Save draft"
          ) : (
            "Create draft"
          )}
        </Button>
      </div>

      <DirtyConfirmDialog
        open={confirmDiscard}
        description="You have unsaved edits in this draft composer. Discard them or continue editing."
        canSave={canSave}
        saveLabel={existing ? "Save draft" : "Create draft"}
        onContinue={() => setConfirmDiscard(false)}
        onDiscard={() => {
          setConfirmDiscard(false);
          onClose();
        }}
        onSave={() => {
          setConfirmDiscard(false);
          void handleSave();
        }}
      />
    </aside>
  );

  if (overlay) {
    return (
      <div
        className={cn(
          "fixed inset-0 z-40 flex justify-end bg-black/45",
          exiting ? "pointer-events-none animate-overlayExit" : "animate-overlayFade",
        )}
      >
        <button
          type="button"
          aria-label="Close composer backdrop"
          className="h-full flex-1 cursor-default border-0 bg-transparent"
          onClick={requestClose}
        />
        <div
          className={cn(
            "flex h-full",
            exiting ? "animate-drawerRightExit" : "animate-drawerRightEnter",
          )}
        >
          {panelBody}
        </div>
      </div>
    );
  }

  return panelBody;
}
