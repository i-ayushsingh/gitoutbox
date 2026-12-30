import { AlertTriangle, Copy, FileText, Plus, Search, Sparkles, Trash2 } from "lucide-react";
import { useMemo, useRef, useState } from "react";
import { findUnresolvedTemplateVars } from "../features/composer/commitMessage";
import { DirtyConfirmDialog } from "../features/composer/CommitMessageEditor";
import type { Template } from "../lib/ipc";
import { expandTemplate, usesSingleFileVariable } from "../lib/templates";
import { cn } from "../lib/utils";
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
  EmptyState,
  IconButton,
  Input,
  Textarea,
} from "./ui";

const SUPPORTED_VARS: { token: string; desc: string }[] = [
  { token: "{filename}", desc: "Filename with extension (single file)" },
  { token: "{stem}", desc: "Filename without extension (single file)" },
  { token: "{extension}", desc: "File extension (single file)" },
  { token: "{directory}", desc: "Parent directory (single file)" },
  { token: "{path}", desc: "Full relative path (single file)" },
  { token: "{file_count}", desc: "Number of files in commit" },
  { token: "{repo}", desc: "Repository name" },
  { token: "{branch}", desc: "Target branch name" },
];

const SAMPLE_CONTEXTS: {
  id: string;
  label: string;
  files: { path: string }[];
  repo: string;
  branch: string;
}[] = [
  {
    id: "single",
    label: "Single modified file",
    files: [{ path: "src/components/DraftsView.tsx" }],
    repo: "gitoutbox",
    branch: "next",
  },
  {
    id: "multi",
    label: "Multiple source files (3)",
    files: [
      { path: "src/features/composer/grouping.ts" },
      { path: "src/features/composer/commitMessage.ts" },
      { path: "tests/phase4f.spec.tsx" },
    ],
    repo: "gitoutbox",
    branch: "next",
  },
  {
    id: "docs",
    label: "Documentation file",
    files: [{ path: "docs/scheduler.md" }],
    repo: "gitoutbox",
    branch: "main",
  },
  {
    id: "root",
    label: "Root-level file",
    files: [{ path: "README.md" }],
    repo: "gitoutbox",
    branch: "main",
  },
  {
    id: "noext",
    label: "Extensionless file",
    files: [{ path: "Makefile" }],
    repo: "gitoutbox",
    branch: "main",
  },
];

const STARTER_TEMPLATES: { name: string; template: string; note: string }[] = [
  { name: "General file update", template: "chore: update {filename}", note: "Single file" },
  {
    name: "Conventional feature",
    template: "feat({directory}): add {filename}",
    note: "Single file",
  },
  { name: "Bug fix", template: "fix({stem}): update {filename}", note: "Single file" },
  { name: "Documentation update", template: "docs: update {filename}", note: "Docs" },
  { name: "Refactoring", template: "refactor: reorganize {directory}", note: "Single file" },
  { name: "Test update", template: "test: update {filename}", note: "Tests" },
  {
    name: "Multi-file maintenance",
    template: "chore({repo}): update {file_count} files on {branch}",
    note: "Multi-file safe",
  },
];

export function TemplatesView({
  templates,
  onRefresh,
  onCreate,
  onUpdate,
  onDuplicate,
  onDelete,
}: {
  templates: Template[];
  onRefresh: () => void;
  onCreate: (name: string, template: string) => Promise<void>;
  onUpdate: (name: string, template: string) => Promise<void>;
  onDuplicate: (sourceName: string) => Promise<void>;
  onDelete: (name: string) => Promise<void>;
}) {
  const [search, setSearch] = useState("");
  const [selectedName, setSelectedName] = useState<string | null>(() => templates[0]?.name ?? null);
  const [showStarters, setShowStarters] = useState(false);

  // Editor state
  const [isCreating, setIsCreating] = useState(false);
  const [draftName, setDraftName] = useState(() => templates[0]?.name ?? "");
  const [draftBody, setDraftBody] = useState(() => templates[0]?.template ?? "");
  const [initialName, setInitialName] = useState(() => templates[0]?.name ?? "");
  const [initialBody, setInitialBody] = useState(() => templates[0]?.template ?? "");
  const [sampleId, setSampleId] = useState("single");
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<string | null>(null);
  const [pendingAction, setPendingAction] = useState<(() => void) | null>(null);

  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return templates;
    return templates.filter(
      (t) => t.name.toLowerCase().includes(q) || t.template.toLowerCase().includes(q),
    );
  }, [templates, search]);

  const isDirty = draftName !== initialName || draftBody !== initialBody;

  const sample = SAMPLE_CONTEXTS.find((s) => s.id === sampleId) ?? SAMPLE_CONTEXTS[0];
  const expandedPreview = useMemo(
    () =>
      expandTemplate(draftBody, sample.files, {
        repo: sample.repo,
        branch: sample.branch,
      }),
    [draftBody, sample],
  );
  const unknownVars = useMemo(() => findUnresolvedTemplateVars(draftBody), [draftBody]);
  const multiFileWarn = sample.files.length > 1 && usesSingleFileVariable(draftBody);

  const applySelection = (fn: () => void) => {
    if (isDirty) {
      setPendingAction(() => fn);
      return;
    }
    fn();
  };

  const selectTemplate = (tpl: Template) => {
    applySelection(() => {
      setIsCreating(false);
      setShowStarters(false);
      setSelectedName(tpl.name);
      setDraftName(tpl.name);
      setDraftBody(tpl.template);
      setInitialName(tpl.name);
      setInitialBody(tpl.template);
      setSaveError(null);
    });
  };

  const startNew = (starter?: { name: string; template: string }) => {
    applySelection(() => {
      setIsCreating(true);
      setShowStarters(false);
      setSelectedName(null);
      setDraftName(starter?.name ?? "");
      setDraftBody(starter?.template ?? "");
      setInitialName("");
      setInitialBody("");
      setSaveError(null);
    });
  };

  const insertVariable = (token: string) => {
    const el = textareaRef.current;
    if (!el) {
      setDraftBody((prev) => prev + token);
      return;
    }
    const start = el.selectionStart ?? draftBody.length;
    const end = el.selectionEnd ?? draftBody.length;
    const next = draftBody.slice(0, start) + token + draftBody.slice(end);
    setDraftBody(next);
    requestAnimationFrame(() => {
      el.focus();
      const pos = start + token.length;
      el.setSelectionRange(pos, pos);
    });
  };

  const canSave = draftName.trim().length > 0 && draftBody.trim().length > 0 && !saving;

  const handleSave = async () => {
    if (!canSave) return;
    setSaving(true);
    setSaveError(null);
    try {
      const name = draftName.trim();
      const body = draftBody.trim();
      if (isCreating) {
        await onCreate(name, body);
        setIsCreating(false);
      } else {
        await onUpdate(name, body);
      }
      setSelectedName(name);
      setInitialName(name);
      setInitialBody(body);
      onRefresh();
    } catch (e) {
      setSaveError(String(e));
    } finally {
      setSaving(false);
    }
  };

  const handleDuplicate = async (name: string) => {
    await onDuplicate(name);
    onRefresh();
  };

  const handleDelete = async (name: string) => {
    await onDelete(name);
    setDeleteTarget(null);
    if (selectedName === name) {
      const remaining = templates.filter((t) => t.name !== name);
      if (remaining[0]) {
        setSelectedName(remaining[0].name);
        setDraftName(remaining[0].name);
        setDraftBody(remaining[0].template);
        setInitialName(remaining[0].name);
        setInitialBody(remaining[0].template);
      } else {
        setSelectedName(null);
        setDraftName("");
        setDraftBody("");
        setInitialName("");
        setInitialBody("");
      }
    }
    onRefresh();
  };

  return (
    <div className="flex h-full min-h-0 flex-col bg-[var(--color-workspace)] p-[var(--workspace-pad)]">
      <div className="mb-3 flex shrink-0 flex-wrap items-center justify-between gap-2 px-0.5">
        <div className="flex items-center gap-2.5">
          <h1 className="text-[24px] leading-8 font-semibold tracking-[-0.02em] text-[var(--color-text)]">
            Templates
          </h1>
          <Badge variant="neutral" className="tabular-nums">
            {templates.length}
          </Badge>
        </div>
        <div className="flex items-center gap-2">
          <Button variant="outline" size="sm" onClick={() => setShowStarters((v) => !v)}>
            <Sparkles className="size-3.5" aria-hidden="true" />
            Starter templates
          </Button>
          <Button variant="primary" size="sm" onClick={() => startNew()}>
            <Plus className="size-3.5" aria-hidden="true" />
            New template
          </Button>
        </div>
      </div>

      <div className="grid min-h-0 flex-1 grid-cols-1 gap-3 lg:grid-cols-[minmax(260px,310px)_minmax(0,1fr)]">
        {/* Searchable Template List */}
        <section
          aria-label="Template list"
          className="flex min-h-0 flex-col overflow-hidden rounded-[var(--radius-panel)] border border-[var(--color-border-subtle)] bg-[var(--color-panel)]"
        >
          <div className="shrink-0 border-b border-[var(--color-border-subtle)] bg-[var(--color-surface)] p-3">
            <div className="relative">
              <Search
                className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-[var(--color-tertiary)]"
                aria-hidden="true"
              />
              <Input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search templates…"
                aria-label="Search templates"
                className="h-8 pl-8 text-[12px]"
              />
            </div>
          </div>

          <div className="min-h-0 flex-1 overflow-y-auto">
            {filtered.length === 0 ? (
              <div className="p-4 text-center text-[12px] text-[var(--color-tertiary)]">
                {templates.length === 0
                  ? "No templates yet. Create one or pick a starter."
                  : "No matching templates."}
              </div>
            ) : (
              <ul className="divide-y divide-[var(--color-border-subtle)]">
                {filtered.map((tpl) => {
                  const active = !isCreating && selectedName === tpl.name;
                  return (
                    <li key={tpl.name}>
                      <button
                        type="button"
                        onClick={() => selectTemplate(tpl)}
                        className={cn(
                          "flex w-full cursor-pointer flex-col items-start gap-1 px-3.5 py-2.5 text-left transition-colors",
                          active ? "bg-[var(--color-selected)]" : "hover:bg-[var(--color-hover)]",
                        )}
                      >
                        <span className="truncate text-[13px] font-medium text-[var(--color-text)]">
                          {tpl.name}
                        </span>
                        <span className="line-clamp-1 font-[family-name:var(--font-mono)] text-[11px] text-[var(--color-secondary)]">
                          {tpl.template}
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        </section>

        {/* Contextual Editor + Live Preview OR Starter Gallery */}
        <section
          aria-label={showStarters ? "Starter templates" : "Template editor"}
          className="flex min-h-0 flex-col overflow-hidden rounded-[var(--radius-panel)] border border-[var(--color-border-subtle)] bg-[var(--color-panel)]"
        >
          {showStarters ? (
            <div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-5">
              <div className="flex items-center justify-between gap-2">
                <div>
                  <h2 className="text-[16px] font-semibold text-[var(--color-text)]">
                    Starter templates
                  </h2>
                  <p className="text-[12px] text-[var(--color-secondary)]">
                    Pick a starter to customize in the editor. Nothing is saved or overwritten until
                    you explicitly save.
                  </p>
                </div>
                <Button variant="ghost" size="sm" onClick={() => setShowStarters(false)}>
                  Close
                </Button>
              </div>
              <div className="grid grid-cols-1 gap-2.5 md:grid-cols-2">
                {STARTER_TEMPLATES.map((st) => (
                  <div
                    key={st.name}
                    className="flex flex-col justify-between gap-2 rounded-[10px] border border-[var(--color-border-subtle)] bg-[var(--color-surface)] p-3.5"
                  >
                    <div>
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[13px] font-medium text-[var(--color-text)]">
                          {st.name}
                        </span>
                        <Badge variant="neutral" className="text-[10px]">
                          {st.note}
                        </Badge>
                      </div>
                      <code className="mt-1.5 block rounded-[6px] border border-[var(--color-border-subtle)] bg-[var(--color-workspace)] px-2.5 py-1.5 font-[family-name:var(--font-mono)] text-[11px] text-[var(--color-secondary)]">
                        {st.template}
                      </code>
                    </div>
                    <Button
                      variant="outline"
                      size="sm"
                      className="self-start"
                      onClick={() => startNew(st)}
                    >
                      Use starter
                    </Button>
                  </div>
                ))}
              </div>
            </div>
          ) : !isCreating && !selectedName ? (
            <EmptyState
              icon={FileText}
              title="Select or create a template"
              hint="Choose a template on the left, create a new one, or explore the starter gallery."
              action={
                <div className="flex gap-2">
                  <Button variant="outline" size="sm" onClick={() => setShowStarters(true)}>
                    Browse starters
                  </Button>
                  <Button variant="primary" size="sm" onClick={() => startNew()}>
                    New template
                  </Button>
                </div>
              }
            />
          ) : (
            <>
              <div className="flex shrink-0 items-center justify-between gap-2 border-b border-[var(--color-border-subtle)] bg-[var(--color-surface)] px-5 py-3">
                <h2 className="text-[15px] font-semibold text-[var(--color-text)]">
                  {isCreating ? "New template" : `Edit "${selectedName}"`}
                </h2>
                {!isCreating && selectedName && (
                  <div className="flex items-center gap-1.5">
                    <Button
                      variant="outline"
                      size="sm"
                      className="h-7 gap-1"
                      onClick={() => handleDuplicate(selectedName)}
                    >
                      <Copy className="size-3.5" aria-hidden="true" />
                      Duplicate
                    </Button>
                    <IconButton
                      label={`Delete template ${selectedName}`}
                      size="icon-sm"
                      className="hover:text-[var(--color-error)]"
                      onClick={() => setDeleteTarget(selectedName)}
                    >
                      <Trash2 className="size-3.5" aria-hidden="true" />
                    </IconButton>
                  </div>
                )}
              </div>

              <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-5">
                <div>
                  <label
                    htmlFor="tpl-name"
                    className="mb-1 block text-[12px] font-medium text-[var(--color-secondary)]"
                  >
                    Template name
                  </label>
                  <Input
                    id="tpl-name"
                    value={draftName}
                    onChange={(e) => setDraftName(e.target.value)}
                    disabled={!isCreating}
                    placeholder="Conventional feature"
                  />
                  {!isCreating && (
                    <p className="mt-1 text-[11px] text-[var(--color-tertiary)]">
                      Template names are immutable keys. Use Duplicate to create a renamed copy.
                    </p>
                  )}
                </div>

                <div>
                  <label
                    htmlFor="tpl-body"
                    className="mb-1 block text-[12px] font-medium text-[var(--color-secondary)]"
                  >
                    Message pattern
                  </label>
                  <Textarea
                    ref={textareaRef}
                    id="tpl-body"
                    rows={4}
                    value={draftBody}
                    onChange={(e) => setDraftBody(e.target.value)}
                    placeholder="feat({directory}): add {filename}"
                    className="font-[family-name:var(--font-mono)] text-[12px]"
                  />

                  <div className="mt-2 flex flex-wrap gap-1.5">
                    {SUPPORTED_VARS.map((v) => (
                      <button
                        key={v.token}
                        type="button"
                        title={v.desc}
                        onClick={() => insertVariable(v.token)}
                        className="cursor-pointer rounded-[6px] border border-[var(--color-border-subtle)] bg-[var(--color-surface)] px-2 py-0.5 font-[family-name:var(--font-mono)] text-[11px] text-[var(--color-accent)] hover:bg-[var(--color-hover)]"
                      >
                        {v.token}
                      </button>
                    ))}
                  </div>
                </div>

                {unknownVars.length > 0 && (
                  <div className="flex items-start gap-2 rounded-[8px] border border-[color-mix(in_srgb,var(--color-warning)_32%,transparent)] bg-[color-mix(in_srgb,var(--color-warning)_8%,var(--color-surface))] px-3 py-2 text-[12px] text-[var(--color-warning)]">
                    <AlertTriangle className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
                    <span>
                      Unknown variable{unknownVars.length === 1 ? "" : "s"} will remain literal:{" "}
                      {unknownVars.map((v) => `{${v}}`).join(", ")}
                    </span>
                  </div>
                )}

                {multiFileWarn && (
                  <div className="flex items-start gap-2 rounded-[8px] border border-[color-mix(in_srgb,var(--color-warning)_32%,transparent)] bg-[color-mix(in_srgb,var(--color-warning)_8%,var(--color-surface))] px-3 py-2 text-[12px] text-[var(--color-warning)]">
                    <AlertTriangle className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
                    <span>
                      Single-file variables resolve to placeholder labels when applied to a
                      multi-file commit group.
                    </span>
                  </div>
                )}

                {/* Live Expansion Preview */}
                <div className="rounded-[10px] border border-[var(--color-border-subtle)] bg-[var(--color-workspace)] p-3.5">
                  <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                    <span className="text-[11px] font-medium uppercase tracking-[0.06em] text-[var(--color-tertiary)]">
                      Live expansion preview (sample data)
                    </span>
                    <select
                      aria-label="Sample preview context"
                      value={sampleId}
                      onChange={(e) => setSampleId(e.target.value)}
                      className="h-7 rounded-[6px] border border-[var(--color-border)] bg-[var(--color-surface)] px-2 text-[11px] text-[var(--color-text)] outline-none"
                    >
                      {SAMPLE_CONTEXTS.map((sc) => (
                        <option key={sc.id} value={sc.id}>
                          {sc.label}
                        </option>
                      ))}
                    </select>
                  </div>
                  <pre className="whitespace-pre-wrap break-words font-[family-name:var(--font-mono)] text-[12px] text-[var(--color-text)]">
                    {expandedPreview || "(empty output)"}
                  </pre>
                </div>

                {saveError && (
                  <div
                    role="alert"
                    className="flex items-start gap-2 rounded-[8px] border border-[color-mix(in_srgb,var(--color-error)_32%,transparent)] bg-[color-mix(in_srgb,var(--color-error)_10%,var(--color-surface))] px-3 py-2 text-[12px] text-[var(--color-error)]"
                  >
                    <AlertTriangle className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
                    <span>{saveError}</span>
                  </div>
                )}
              </div>

              <div className="flex shrink-0 items-center justify-end gap-2 border-t border-[var(--color-border-subtle)] bg-[var(--color-surface)] px-5 py-3">
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={!isDirty || saving}
                  onClick={() => {
                    setDraftName(initialName);
                    setDraftBody(initialBody);
                    setSaveError(null);
                  }}
                >
                  Revert
                </Button>
                <Button
                  variant="primary"
                  size="sm"
                  disabled={!canSave || (!isCreating && !isDirty)}
                  onClick={handleSave}
                >
                  {saving ? "Saving…" : isCreating ? "Create template" : "Save changes"}
                </Button>
              </div>
            </>
          )}
        </section>
      </div>

      {/* Delete Confirmation */}
      <AlertDialog
        open={deleteTarget != null}
        onOpenChange={(next) => !next && setDeleteTarget(null)}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete template?</AlertDialogTitle>
            <AlertDialogDescription>
              Are you sure you want to delete &ldquo;{deleteTarget}&rdquo;? Existing draft messages
              created from this template will keep their text.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              className="bg-[var(--color-error)] text-white hover:opacity-90"
              onClick={() => deleteTarget && void handleDelete(deleteTarget)}
            >
              Delete
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <DirtyConfirmDialog
        open={pendingAction != null}
        title="Unsaved template changes"
        description="You have unsaved edits to this template."
        canSave={canSave}
        saveLabel="Save template"
        onContinue={() => setPendingAction(null)}
        onDiscard={() => {
          const fn = pendingAction;
          setPendingAction(null);
          fn?.();
        }}
        onSave={() => {
          void handleSave().then(() => {
            const fn = pendingAction;
            setPendingAction(null);
            fn?.();
          });
        }}
      />
    </div>
  );
}
