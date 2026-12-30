import { AlertTriangle, ArrowRight, Eye, Loader2, Plus, Trash2 } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  assembleCommitMessage,
  createMessageDraftFromRaw,
  emptyMessageDraft,
  isMessageDraftDirty,
  type MessageDraft,
  validateCommitMessage,
} from "../features/composer/commitMessage";
import { CommitMessageEditor, DirtyConfirmDialog } from "../features/composer/CommitMessageEditor";
import type { Change, QueueItem, QueueItemFile, Template } from "../lib/ipc";
import { expandTemplate } from "../lib/templates";
import { cn } from "../lib/utils";
import {
  Badge,
  Button,
  Checkbox,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  IconButton,
  Input,
} from "./ui";

export function EditDraftDialog({
  open,
  item,
  changes,
  assignedPaths,
  repoName,
  branch,
  templates,
  onClose,
  onSave,
  onInspectFile,
}: {
  open: boolean;
  item: QueueItem | null;
  changes: Change[];
  assignedPaths: Set<string>;
  repoName: string;
  branch: string;
  templates: Template[];
  onClose: () => void;
  onSave: (
    commitMessage: string,
    targetBranch: string,
    files: QueueItemFile[],
    confirmRefingerprint?: boolean,
  ) => Promise<void>;
  onInspectFile?: (path: string) => void;
}) {
  const [messageDraft, setMessageDraft] = useState<MessageDraft>(() => emptyMessageDraft());
  const [targetBranch, setTargetBranch] = useState("");
  const [files, setFiles] = useState<QueueItemFile[]>([]);
  const [showAddFiles, setShowAddFiles] = useState(false);
  const [confirmRefingerprint, setConfirmRefingerprint] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [confirmDiscard, setConfirmDiscard] = useState(false);

  const initialDraftRef = useRef<MessageDraft>(emptyMessageDraft());
  const initialBranchRef = useRef("");
  const initialFilesRef = useRef<QueueItemFile[]>([]);
  const savingRef = useRef(false);

  useEffect(() => {
    if (!open || !item) return;
    const initDraft = createMessageDraftFromRaw(item.commit_message);
    const initBranch = item.target_branch || branch;
    const initFiles = [...item.files];
    initialDraftRef.current = initDraft;
    initialBranchRef.current = initBranch;
    initialFilesRef.current = initFiles;
    setMessageDraft(initDraft);
    setTargetBranch(initBranch);
    setFiles(initFiles);
    setShowAddFiles(false);
    setConfirmRefingerprint(false);
    setSaving(false);
    savingRef.current = false;
    setSaveError(null);
    setConfirmDiscard(false);
  }, [open, item, branch]);

  const rawMessage = useMemo(() => assembleCommitMessage(messageDraft), [messageDraft]);
  const effectiveBranch = targetBranch.trim() || branch;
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

  const filesDirty = useMemo(() => {
    const a = initialFilesRef.current.map((f) => f.path).sort();
    const b = files.map((f) => f.path).sort();
    if (a.length !== b.length) return true;
    return a.some((p, i) => p !== b[i]);
  }, [files]);

  const isDirty = useMemo(
    () =>
      open &&
      (filesDirty ||
        targetBranch !== initialBranchRef.current ||
        isMessageDraftDirty(messageDraft, initialDraftRef.current)),
    [open, filesDirty, targetBranch, messageDraft],
  );

  const currentPaths = useMemo(() => new Set(files.map((f) => f.path)), [files]);
  const availableChanges = useMemo(
    () => changes.filter((c) => !currentPaths.has(c.path) && !assignedPaths.has(c.path)),
    [changes, currentPaths, assignedPaths],
  );

  if (!item) return null;

  const isEditable = item.status === "Draft" || item.status === "Scheduled";
  const needsRefingerprintConfirm = item.status === "Scheduled" && filesDirty;
  const canSave =
    isEditable &&
    validation.errors.length === 0 &&
    Boolean(effectiveBranch.trim()) &&
    Boolean(expandedMessage.trim()) &&
    (!needsRefingerprintConfirm || confirmRefingerprint) &&
    !saving;

  const requestClose = () => {
    if (savingRef.current) return;
    if (isDirty) {
      setConfirmDiscard(true);
      return;
    }
    onClose();
  };

  const handleSave = async () => {
    if (!canSave || savingRef.current) return;
    savingRef.current = true;
    setSaving(true);
    setSaveError(null);
    try {
      await onSave(
        expandedMessage.trim(),
        effectiveBranch,
        files,
        needsRefingerprintConfirm ? confirmRefingerprint : false,
      );
    } catch (e) {
      setSaveError(String(e));
      savingRef.current = false;
      setSaving(false);
    }
  };

  const removeFile = (path: string) => {
    setFiles((prev) => prev.filter((f) => f.path !== path));
  };

  const addFile = (change: Change) => {
    setFiles((prev) => [
      ...prev,
      { path: change.path, original_path: change.original_path, change_type: change.change_type },
    ]);
  };

  return (
    <>
      <Dialog open={open} onOpenChange={(next) => !next && requestClose()}>
        <DialogContent className="flex max-h-[86vh] w-full max-w-2xl flex-col gap-0 overflow-hidden p-0">
          <DialogHeader className="shrink-0 border-b border-[var(--color-border-subtle)] px-5 py-4">
            <div className="flex items-center gap-2 pr-6">
              <DialogTitle className="text-[18px] font-semibold">
                {item.status === "Scheduled" ? "Edit scheduled item" : "Edit draft"}
              </DialogTitle>
              <Badge variant={item.status === "Scheduled" ? "info" : "neutral"}>
                {item.status}
              </Badge>
            </div>
            <DialogDescription className="text-[12px] text-[var(--color-secondary)]">
              Update the commit message, target branch, or assigned files. Changes do not touch your
              working tree.
            </DialogDescription>
          </DialogHeader>

          <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-5 py-4">
            {item.status === "Scheduled" && !filesDirty && (
              <div className="flex items-start gap-2 rounded-[8px] border border-[color-mix(in_srgb,var(--color-info)_30%,transparent)] bg-[color-mix(in_srgb,var(--color-info)_8%,var(--color-surface))] px-3 py-2 text-[12px] text-[var(--color-info)]">
                <AlertTriangle className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
                <span>
                  Editing only the message or branch preserves existing file fingerprints without
                  re-reading your working tree.
                </span>
              </div>
            )}

            {needsRefingerprintConfirm && (
              <div className="space-y-2 rounded-[8px] border border-[color-mix(in_srgb,var(--color-warning)_36%,transparent)] bg-[color-mix(in_srgb,var(--color-warning)_10%,var(--color-surface))] px-3 py-2.5 text-[12px] text-[var(--color-warning)]">
                <div className="flex items-start gap-2">
                  <AlertTriangle className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
                  <span>
                    File membership changed on a scheduled item. Existing unchanged files keep their
                    original fingerprints; newly added files will be fingerprinted from your working
                    tree.
                  </span>
                </div>
                <div className="flex items-center gap-2 pl-5">
                  <Checkbox
                    id="edit-confirm-refingerprint"
                    checked={confirmRefingerprint}
                    onCheckedChange={(v) => setConfirmRefingerprint(v === true)}
                  />
                  <label
                    htmlFor="edit-confirm-refingerprint"
                    className="cursor-pointer font-medium text-[var(--color-text)]"
                  >
                    I reviewed these file changes and confirm fingerprinting newly added files
                  </label>
                </div>
              </div>
            )}

            {!isEditable && (
              <div className="flex items-start gap-2 rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface)] px-3 py-2 text-[12px] text-[var(--color-secondary)]">
                <AlertTriangle className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
                <span>Items in status "{item.status}" cannot be edited directly.</span>
              </div>
            )}

            <CommitMessageEditor
              value={messageDraft}
              onChange={setMessageDraft}
              files={files}
              repoName={repoName}
              branch={effectiveBranch}
              templates={templates}
              compact
            />

            {/* Target Branch */}
            <div>
              <label
                htmlFor="edit-draft-branch"
                className="mb-1 block text-[12px] font-medium text-[var(--color-secondary)]"
              >
                Target branch
              </label>
              <Input
                id="edit-draft-branch"
                value={targetBranch}
                onChange={(e) => setTargetBranch(e.target.value)}
                placeholder={branch}
                disabled={!isEditable}
                className="font-[family-name:var(--font-mono)] text-[12px]"
              />
            </div>

            {/* Assigned Files */}
            <div>
              <div className="mb-1.5 flex items-center justify-between">
                <span className="text-[12px] font-medium text-[var(--color-secondary)]">
                  Assigned files ({files.length})
                </span>
                {isEditable && (
                  <Button
                    variant="ghost"
                    size="sm"
                    className="h-7 gap-1 px-2 text-[12px] text-[var(--color-accent)]"
                    onClick={() => setShowAddFiles((v) => !v)}
                  >
                    <Plus className="size-3.5" aria-hidden="true" />
                    {showAddFiles ? "Hide available" : "Add files"}
                  </Button>
                )}
              </div>

              <ul className="divide-y divide-[var(--color-border-subtle)] overflow-hidden rounded-[9px] border border-[var(--color-border-subtle)] bg-[var(--color-surface)]">
                {files.map((f) => (
                  <li key={f.path} className="flex items-center justify-between gap-2 px-3 py-2">
                    <div className="min-w-0 flex-1">
                      <div className="truncate font-[family-name:var(--font-mono)] text-[12px] text-[var(--color-text)]">
                        {f.path}
                      </div>
                      {f.original_path && (
                        <div className="flex items-center gap-1 truncate font-[family-name:var(--font-mono)] text-[10px] text-[var(--color-tertiary)]">
                          <span>{f.original_path}</span>
                          <ArrowRight className="size-2.5 shrink-0" aria-hidden="true" />
                          <span>{f.path}</span>
                        </div>
                      )}
                    </div>
                    <Badge
                      variant="neutral"
                      className="shrink-0 font-[family-name:var(--font-mono)] text-[10px]"
                    >
                      {f.change_type}
                    </Badge>
                    <div className="flex shrink-0 items-center gap-0.5">
                      {onInspectFile && (
                        <IconButton
                          label={`Inspect ${f.path}`}
                          size="icon-sm"
                          className="size-6"
                          onClick={() => onInspectFile(f.path)}
                        >
                          <Eye className="size-3.5" aria-hidden="true" />
                        </IconButton>
                      )}
                      {isEditable && (
                        <IconButton
                          label={`Remove ${f.path}`}
                          size="icon-sm"
                          className="size-6 hover:text-[var(--color-error)]"
                          onClick={() => removeFile(f.path)}
                        >
                          <Trash2 className="size-3.5" aria-hidden="true" />
                        </IconButton>
                      )}
                    </div>
                  </li>
                ))}
                {files.length === 0 && (
                  <li className="px-3 py-3 text-[12px] text-[var(--color-tertiary)]">
                    No files assigned. Add at least one file to save this draft.
                  </li>
                )}
              </ul>

              {showAddFiles && (
                <div className="mt-2 overflow-hidden rounded-[9px] border border-[var(--color-border)] bg-[var(--color-workspace)]">
                  <div className="border-b border-[var(--color-border-subtle)] px-3 py-1.5 text-[11px] font-medium uppercase tracking-[0.06em] text-[var(--color-tertiary)]">
                    Available unassigned files ({availableChanges.length})
                  </div>
                  {availableChanges.length === 0 ? (
                    <p className="px-3 py-2.5 text-[12px] text-[var(--color-tertiary)]">
                      All changed files are either already in this draft or assigned elsewhere.
                    </p>
                  ) : (
                    <ul className="max-h-36 divide-y divide-[var(--color-border-subtle)] overflow-y-auto">
                      {availableChanges.map((c) => (
                        <li key={c.path}>
                          <button
                            type="button"
                            onClick={() => addFile(c)}
                            className="flex w-full cursor-pointer items-center justify-between gap-2 px-3 py-1.5 text-left text-[12px] hover:bg-[var(--color-hover)]"
                          >
                            <span className="min-w-0 flex-1 truncate font-[family-name:var(--font-mono)] text-[var(--color-text)]">
                              {c.path}
                            </span>
                            <span
                              className={cn(
                                "shrink-0 font-[family-name:var(--font-mono)] text-[10px]",
                                c.change_type === "untracked"
                                  ? "text-[var(--color-success)]"
                                  : c.change_type === "deleted"
                                    ? "text-[var(--color-error)]"
                                    : "text-[var(--color-warning)]",
                              )}
                            >
                              {c.change_type}
                            </span>
                          </button>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              )}
            </div>

            {saveError && (
              <div
                role="alert"
                className="flex items-start gap-2 rounded-[8px] border border-[color-mix(in_srgb,var(--color-error)_35%,transparent)] bg-[color-mix(in_srgb,var(--color-error)_10%,var(--color-surface))] px-3 py-2 text-[12px] text-[var(--color-error)]"
              >
                <AlertTriangle className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
                <span>{saveError}</span>
              </div>
            )}
          </div>

          <div className="flex shrink-0 items-center justify-end gap-2 border-t border-[var(--color-border-subtle)] bg-[var(--color-surface)] px-5 py-3">
            <Button variant="ghost" size="sm" onClick={requestClose} disabled={saving}>
              Cancel
            </Button>
            <Button variant="primary" size="sm" onClick={handleSave} disabled={!canSave}>
              {saving ? (
                <>
                  <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
                  Saving…
                </>
              ) : (
                "Save changes"
              )}
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      <DirtyConfirmDialog
        open={confirmDiscard}
        description="Discard your unsaved edits to this draft, or continue editing."
        canSave={canSave}
        saveLabel="Save changes"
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
    </>
  );
}
