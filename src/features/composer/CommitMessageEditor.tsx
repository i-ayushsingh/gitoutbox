import { AlertTriangle, Check, FileCode2, Info, Settings, Sparkles } from "lucide-react";
import { useId, useMemo, useState } from "react";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "../../components/ui/alert-dialog";
import { Button } from "../../components/ui/button";
import { Input, Textarea } from "../../components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "../../components/ui/popover";
import { Tooltip, TooltipContent, TooltipTrigger } from "../../components/ui/tooltip";
import type { Template } from "../../lib/ipc";
import { expandTemplate, usesSingleFileVariable } from "../../lib/templates";
import { cn } from "../../lib/utils";
import {
  assembleCommitMessage,
  CONVENTIONAL_TYPES,
  createMessageDraftFromRaw,
  type MessageDraft,
  type MessageMode,
  RECOMMENDED_TITLE_LIMIT,
  SOFT_TITLE_LIMIT,
  switchMessageMode,
  validateCommitMessage,
} from "./commitMessage";

const TEMPLATE_VARS_DOC: { name: string; desc: string }[] = [
  { name: "{filename}", desc: "Filename with extension (single file only)" },
  { name: "{stem}", desc: "Filename without extension (single file only)" },
  { name: "{extension}", desc: "File extension (single file only)" },
  { name: "{directory}", desc: "Parent directory (single file only)" },
  { name: "{path}", desc: "Full relative path (single file only)" },
  { name: "{file_count}", desc: "Number of files in the commit" },
  { name: "{repo}", desc: "Repository name" },
  { name: "{branch}", desc: "Target branch name" },
];

const LAST_TEMPLATE_KEY = "gitoutbox.lastTemplate";

export function CommitMessageEditor({
  value,
  onChange,
  files,
  repoName,
  branch,
  templates,
  onNavigateToTemplates,
  compact = false,
  autoFocusTitle = false,
}: {
  value: MessageDraft;
  onChange: (next: MessageDraft) => void;
  files: { path: string }[];
  repoName: string;
  branch: string;
  templates: Template[];
  onNavigateToTemplates?: () => void;
  compact?: boolean;
  autoFocusTitle?: boolean;
}) {
  const uid = useId();
  const [selectedTemplateName, setSelectedTemplateName] = useState<string>(() => {
    try {
      const last = localStorage.getItem(LAST_TEMPLATE_KEY);
      if (last && templates.some((t) => t.name === last)) return last;
    } catch {}
    return templates[0]?.name ?? "";
  });
  const [templateSearch, setTemplateSearch] = useState("");
  const [modeSwitchNotice, setModeSwitchNotice] = useState<string | null>(null);
  const [customTypeActive, setCustomTypeActive] = useState<boolean>(
    () =>
      value.convType.length > 0 &&
      !CONVENTIONAL_TYPES.includes(value.convType as (typeof CONVENTIONAL_TYPES)[number]),
  );
  const [expandedBody, setExpandedBody] = useState(false);

  const rawAssembled = useMemo(() => assembleCommitMessage(value), [value]);
  const expandedPreview = useMemo(
    () => expandTemplate(rawAssembled, files, { repo: repoName, branch: branch || "main" }),
    [rawAssembled, files, repoName, branch],
  );
  const validation = useMemo(
    () => validateCommitMessage(value, expandedPreview, files.length),
    [value, expandedPreview, files.length],
  );

  const warnsSingleFileVar = files.length > 1 && usesSingleFileVariable(rawAssembled);

  const filteredTemplates = useMemo(() => {
    const q = templateSearch.trim().toLowerCase();
    if (!q) return templates;
    return templates.filter(
      (t) => t.name.toLowerCase().includes(q) || t.template.toLowerCase().includes(q),
    );
  }, [templates, templateSearch]);

  const selectedTemplate = templates.find((t) => t.name === selectedTemplateName) ?? null;

  const handleModeSwitch = (target: MessageMode) => {
    const res = switchMessageMode(value, target);
    if (!res.ok) {
      setModeSwitchNotice(res.reason);
      return;
    }
    setModeSwitchNotice(null);
    onChange(res.draft);
  };

  const applyTemplate = (tpl: Template) => {
    setSelectedTemplateName(tpl.name);
    try {
      localStorage.setItem(LAST_TEMPLATE_KEY, tpl.name);
    } catch {}
    const parsed = createMessageDraftFromRaw(tpl.template);
    const tryConv =
      value.mode === "conventional" ? switchMessageMode(parsed, "conventional") : null;
    if (tryConv?.ok) {
      onChange(tryConv.draft);
      setModeSwitchNotice(null);
    } else {
      onChange(parsed);
      if (value.mode === "conventional") {
        setModeSwitchNotice(
          "Template applied in Freeform mode because it does not match Conventional Commits syntax.",
        );
      }
    }
  };

  const titleLengthTone =
    validation.subjectLength > SOFT_TITLE_LIMIT
      ? "text-[var(--color-warning)]"
      : validation.subjectLength > RECOMMENDED_TITLE_LIMIT
        ? "text-[var(--color-secondary)]"
        : "text-[var(--color-tertiary)]";

  const errorId = `${uid}-errors`;
  const hasMessageError = validation.errors.some((e) => !e.includes("at least one file"));

  return (
    <div className={cn("flex flex-col", compact ? "gap-3" : "gap-3.5")}>
      {/* Mode selector + Template popover row */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <fieldset className="inline-flex items-center rounded-[8px] border border-[var(--color-border-subtle)] bg-[var(--color-surface)] p-0.5">
          <legend className="sr-only">Commit message format</legend>
          {(["freeform", "conventional"] as const).map((mode) => {
            const active = value.mode === mode;
            return (
              <button
                key={mode}
                type="button"
                aria-pressed={active}
                onClick={() => handleModeSwitch(mode)}
                className={cn(
                  "h-6.5 cursor-pointer rounded-[6px] px-2.5 text-[12px] font-medium transition-colors duration-[var(--duration-hover)]",
                  active
                    ? "bg-[var(--color-control)] text-[var(--color-text)] shadow-[var(--surface-highlight)]"
                    : "text-[var(--color-secondary)] hover:text-[var(--color-text)]",
                )}
              >
                {mode === "freeform" ? "Freeform" : "Conventional"}
              </button>
            );
          })}
        </fieldset>

        <div className="flex items-center gap-1.5">
          {templates.length > 0 ? (
            <Popover>
              <PopoverTrigger asChild>
                <Button variant="outline" size="sm" className="h-7 gap-1.5 px-2.5 text-[12px]">
                  <FileCode2 className="size-3.5" aria-hidden="true" />
                  Templates
                </Button>
              </PopoverTrigger>
              <PopoverContent align="end" className="w-80 p-2.5">
                <div className="mb-2 flex items-center justify-between">
                  <span className="text-[12px] font-medium text-[var(--color-text)]">
                    Apply template
                  </span>
                  {onNavigateToTemplates && (
                    <button
                      type="button"
                      onClick={onNavigateToTemplates}
                      className="inline-flex cursor-pointer items-center gap-1 text-[11px] text-[var(--color-accent)] hover:underline"
                    >
                      <Settings className="size-3" aria-hidden="true" />
                      Manage
                    </button>
                  )}
                </div>
                <Input
                  value={templateSearch}
                  onChange={(e) => setTemplateSearch(e.target.value)}
                  placeholder="Search templates…"
                  aria-label="Search templates"
                  className="mb-2 h-8 text-[12px]"
                />
                <div className="max-h-48 space-y-1 overflow-y-auto">
                  {filteredTemplates.map((tpl) => {
                    const isSelected = tpl.name === selectedTemplate?.name;
                    return (
                      <button
                        key={tpl.name}
                        type="button"
                        onClick={() => applyTemplate(tpl)}
                        className={cn(
                          "flex w-full cursor-pointer flex-col items-start rounded-[7px] px-2.5 py-1.5 text-left transition-colors",
                          isSelected
                            ? "bg-[var(--color-selected)] text-[var(--color-text)]"
                            : "hover:bg-[var(--color-hover)]",
                        )}
                      >
                        <div className="flex w-full items-center justify-between gap-2">
                          <span className="truncate text-[12px] font-medium text-[var(--color-text)]">
                            {tpl.name}
                          </span>
                          {isSelected && (
                            <Check
                              className="size-3.5 shrink-0 text-[var(--color-accent)]"
                              aria-hidden="true"
                            />
                          )}
                        </div>
                        <span className="mt-0.5 line-clamp-1 font-[family-name:var(--font-mono)] text-[11px] text-[var(--color-secondary)]">
                          {tpl.template}
                        </span>
                      </button>
                    );
                  })}
                  {filteredTemplates.length === 0 && (
                    <p className="px-2 py-3 text-center text-[12px] text-[var(--color-tertiary)]">
                      No matching templates.
                    </p>
                  )}
                </div>
              </PopoverContent>
            </Popover>
          ) : (
            onNavigateToTemplates && (
              <Button
                variant="ghost"
                size="sm"
                className="h-7 gap-1 px-2 text-[12px]"
                onClick={onNavigateToTemplates}
              >
                <Settings className="size-3.5" aria-hidden="true" />
                Templates
              </Button>
            )
          )}

          <Popover>
            <PopoverTrigger asChild>
              <button
                type="button"
                aria-label="Template variables help"
                className="inline-flex size-7 cursor-pointer items-center justify-center rounded-[7px] border border-transparent text-[var(--color-tertiary)] transition-colors hover:border-[var(--color-border-subtle)] hover:bg-[var(--color-hover)] hover:text-[var(--color-text)]"
              >
                <Info className="size-3.5" aria-hidden="true" />
              </button>
            </PopoverTrigger>
            <PopoverContent align="end" className="w-72 p-3">
              <p className="mb-2 text-[12px] font-medium text-[var(--color-text)]">
                Supported template variables
              </p>
              <ul className="space-y-1.5">
                {TEMPLATE_VARS_DOC.map((v) => (
                  <li key={v.name} className="flex flex-col text-[11px]">
                    <code className="font-[family-name:var(--font-mono)] text-[var(--color-accent)]">
                      {v.name}
                    </code>
                    <span className="text-[var(--color-secondary)]">{v.desc}</span>
                  </li>
                ))}
              </ul>
            </PopoverContent>
          </Popover>
        </div>
      </div>

      {modeSwitchNotice && (
        <div
          role="status"
          className="flex items-start gap-2 rounded-[8px] border border-[color-mix(in_srgb,var(--color-warning)_30%,transparent)] bg-[color-mix(in_srgb,var(--color-warning)_8%,var(--color-surface))] px-2.5 py-2 text-[12px] text-[var(--color-warning)]"
        >
          <AlertTriangle className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
          <span>{modeSwitchNotice}</span>
        </div>
      )}

      {/* Inputs */}
      {value.mode === "freeform" ? (
        <div className="space-y-3">
          <div>
            <div className="mb-1 flex items-center justify-between gap-2">
              <label
                htmlFor={`${uid}-title`}
                className="text-[12px] font-medium text-[var(--color-secondary)]"
              >
                Commit title
              </label>
              <span
                className={cn(
                  "font-[family-name:var(--font-mono)] text-[11px] tabular-nums",
                  titleLengthTone,
                )}
              >
                {validation.subjectLength}/{SOFT_TITLE_LIMIT}
              </span>
            </div>
            <Input
              id={`${uid}-title`}
              value={value.freeformTitle}
              autoFocus={autoFocusTitle}
              onChange={(e) => {
                setModeSwitchNotice(null);
                onChange({ ...value, freeformTitle: e.target.value });
              }}
              placeholder="Summarize what changed and why"
              aria-invalid={hasMessageError || undefined}
              aria-describedby={validation.errors.length > 0 ? errorId : undefined}
              className="text-[13px]"
            />
          </div>

          <div>
            <div className="mb-1 flex items-center justify-between gap-2">
              <label
                htmlFor={`${uid}-body`}
                className="text-[12px] font-medium text-[var(--color-secondary)]"
              >
                Description{" "}
                <span className="font-normal text-[var(--color-tertiary)]">(optional)</span>
              </label>
              <button
                type="button"
                onClick={() => setExpandedBody((v) => !v)}
                className="cursor-pointer text-[11px] text-[var(--color-tertiary)] hover:text-[var(--color-text)]"
              >
                {expandedBody ? "Compact" : "Expand"}
              </button>
            </div>
            <Textarea
              id={`${uid}-body`}
              value={value.freeformBody}
              onChange={(e) => onChange({ ...value, freeformBody: e.target.value })}
              rows={expandedBody ? 8 : compact ? 3 : 4}
              placeholder="Add context, reasoning, or follow-up notes…"
              className="min-h-[76px] resize-y text-[13px] leading-relaxed"
            />
          </div>
        </div>
      ) : (
        <div className="space-y-3">
          <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] items-end gap-2">
            <div>
              <label
                htmlFor={`${uid}-ctype`}
                className="mb-1 block text-[12px] font-medium text-[var(--color-secondary)]"
              >
                Type
              </label>
              {customTypeActive ? (
                <div className="flex items-center gap-1">
                  <Input
                    id={`${uid}-ctype`}
                    value={value.convType}
                    onChange={(e) => onChange({ ...value, convType: e.target.value })}
                    placeholder="custom"
                    aria-label="Custom commit type"
                    className="h-9 font-[family-name:var(--font-mono)] text-[12px]"
                  />
                  <button
                    type="button"
                    onClick={() => {
                      setCustomTypeActive(false);
                      onChange({ ...value, convType: "feat" });
                    }}
                    className="cursor-pointer rounded px-1.5 py-1 text-[11px] text-[var(--color-secondary)] hover:bg-[var(--color-hover)]"
                  >
                    List
                  </button>
                </div>
              ) : (
                <select
                  id={`${uid}-ctype`}
                  value={value.convType}
                  onChange={(e) => {
                    if (e.target.value === "__custom__") {
                      setCustomTypeActive(true);
                      onChange({ ...value, convType: "" });
                    } else {
                      onChange({ ...value, convType: e.target.value });
                    }
                  }}
                  className="h-9 w-full rounded-[var(--radius-control)] border border-[var(--color-border)] bg-[var(--color-surface)] px-2.5 font-[family-name:var(--font-mono)] text-[12px] text-[var(--color-text)] outline-none focus:border-[var(--color-accent)]"
                >
                  {CONVENTIONAL_TYPES.map((t) => (
                    <option key={t} value={t}>
                      {t}
                    </option>
                  ))}
                  <option value="__custom__">custom…</option>
                </select>
              )}
            </div>

            <div>
              <label
                htmlFor={`${uid}-cscope`}
                className="mb-1 block text-[12px] font-medium text-[var(--color-secondary)]"
              >
                Scope <span className="font-normal text-[var(--color-tertiary)]">(opt)</span>
              </label>
              <Input
                id={`${uid}-cscope`}
                value={value.convScope}
                onChange={(e) => onChange({ ...value, convScope: e.target.value })}
                placeholder="explorer"
                className="h-9 font-[family-name:var(--font-mono)] text-[12px]"
              />
            </div>

            <Tooltip>
              <TooltipTrigger asChild>
                <button
                  type="button"
                  aria-pressed={value.convBreaking}
                  aria-label="Mark as breaking change"
                  onClick={() => onChange({ ...value, convBreaking: !value.convBreaking })}
                  className={cn(
                    "inline-flex h-9 w-9 cursor-pointer items-center justify-center rounded-[var(--radius-control)] border font-[family-name:var(--font-mono)] text-[14px] font-bold transition-colors",
                    value.convBreaking
                      ? "border-[var(--color-error)] bg-[color-mix(in_srgb,var(--color-error)_14%,var(--color-surface))] text-[var(--color-error)]"
                      : "border-[var(--color-border)] bg-[var(--color-surface)] text-[var(--color-tertiary)] hover:text-[var(--color-text)]",
                  )}
                >
                  !
                </button>
              </TooltipTrigger>
              <TooltipContent side="top">Breaking change (!)</TooltipContent>
            </Tooltip>
          </div>

          <div>
            <div className="mb-1 flex items-center justify-between gap-2">
              <label
                htmlFor={`${uid}-cdesc`}
                className="text-[12px] font-medium text-[var(--color-secondary)]"
              >
                Description
              </label>
              <span
                className={cn(
                  "font-[family-name:var(--font-mono)] text-[11px] tabular-nums",
                  titleLengthTone,
                )}
              >
                {validation.subjectLength}/{SOFT_TITLE_LIMIT}
              </span>
            </div>
            <Input
              id={`${uid}-cdesc`}
              value={value.convDescription}
              autoFocus={autoFocusTitle}
              onChange={(e) => onChange({ ...value, convDescription: e.target.value })}
              placeholder="add compact directory navigation"
              aria-invalid={hasMessageError || undefined}
              aria-describedby={validation.errors.length > 0 ? errorId : undefined}
              className="text-[13px]"
            />
          </div>

          <div>
            <div className="mb-1 flex items-center justify-between gap-2">
              <label
                htmlFor={`${uid}-cbody`}
                className="text-[12px] font-medium text-[var(--color-secondary)]"
              >
                Body <span className="font-normal text-[var(--color-tertiary)]">(optional)</span>
              </label>
              <button
                type="button"
                onClick={() => setExpandedBody((v) => !v)}
                className="cursor-pointer text-[11px] text-[var(--color-tertiary)] hover:text-[var(--color-text)]"
              >
                {expandedBody ? "Compact" : "Expand"}
              </button>
            </div>
            <Textarea
              id={`${uid}-cbody`}
              value={value.convBody}
              onChange={(e) => onChange({ ...value, convBody: e.target.value })}
              rows={expandedBody ? 7 : compact ? 2 : 3}
              placeholder="Explain motivation and key behavioral details…"
              className="min-h-[64px] resize-y text-[13px] leading-relaxed"
            />
          </div>

          {value.convBreaking && (
            <div>
              <label
                htmlFor={`${uid}-cbreak`}
                className="mb-1 block text-[12px] font-medium text-[var(--color-error)]"
              >
                Breaking change note
              </label>
              <Textarea
                id={`${uid}-cbreak`}
                value={value.convBreakingFooter}
                onChange={(e) => onChange({ ...value, convBreakingFooter: e.target.value })}
                rows={2}
                placeholder="Describe what breaks and how to migrate…"
                className="min-h-[54px] resize-y text-[12px]"
              />
            </div>
          )}
        </div>
      )}

      {/* Warnings */}
      {warnsSingleFileVar && (
        <div className="flex items-start gap-2 rounded-[8px] border border-[color-mix(in_srgb,var(--color-warning)_30%,transparent)] bg-[color-mix(in_srgb,var(--color-warning)_8%,var(--color-surface))] px-2.5 py-2 text-[12px] text-[var(--color-warning)]">
          <AlertTriangle className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
          <span>
            Single-file template variables (e.g.{" "}
            <code className="font-[family-name:var(--font-mono)] text-[11px]">{"{filename}"}</code>,{" "}
            <code className="font-[family-name:var(--font-mono)] text-[11px]">{"{stem}"}</code>)
            cannot resolve for a {files.length}-file commit and will use placeholder labels.
          </span>
        </div>
      )}

      {validation.warnings.map((w) => (
        <div key={w} className="flex items-start gap-2 text-[12px] text-[var(--color-warning)]">
          <Sparkles className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
          <span>{w}</span>
        </div>
      ))}

      {/* Blocking errors */}
      {validation.errors.length > 0 && (
        <div
          id={errorId}
          role="alert"
          className="space-y-1 rounded-[8px] border border-[color-mix(in_srgb,var(--color-error)_32%,transparent)] bg-[color-mix(in_srgb,var(--color-error)_9%,var(--color-surface))] px-2.5 py-2 text-[12px] text-[var(--color-error)]"
        >
          {validation.errors.map((err) => (
            <div key={err} className="flex items-start gap-2">
              <AlertTriangle className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
              <span>{err}</span>
            </div>
          ))}
        </div>
      )}

      {/* Live Preview */}
      <div className="rounded-[9px] border border-[var(--color-border-subtle)] bg-[var(--color-workspace)] px-3 py-2">
        <div className="mb-1 flex items-center justify-between text-[11px] font-medium uppercase tracking-[0.06em] text-[var(--color-tertiary)]">
          <span>Final commit message</span>
          <span className="font-[family-name:var(--font-mono)] normal-case tracking-normal">
            {branch || "main"}
          </span>
        </div>
        {expandedPreview.trim() ? (
          <pre className="whitespace-pre-wrap break-words font-[family-name:var(--font-mono)] text-[12px] leading-relaxed text-[var(--color-text)]">
            {expandedPreview}
          </pre>
        ) : (
          <p className="text-[12px] italic text-[var(--color-tertiary)]">
            Enter a commit message to preview it here.
          </p>
        )}
      </div>
    </div>
  );
}

export function DirtyConfirmDialog({
  open,
  title = "Unsaved composition changes",
  description = "You have unfinished edits that haven't been saved as drafts yet.",
  canSave = false,
  saveLabel = "Save draft",
  onContinue,
  onDiscard,
  onSave,
}: {
  open: boolean;
  title?: string;
  description?: string;
  canSave?: boolean;
  saveLabel?: string;
  onContinue: () => void;
  onDiscard: () => void;
  onSave?: () => void;
}) {
  return (
    <AlertDialog open={open} onOpenChange={(next) => !next && onContinue()}>
      <AlertDialogContent className="max-w-lg p-6">
        <AlertDialogHeader className="space-y-2">
          <AlertDialogTitle>{title}</AlertDialogTitle>
          <AlertDialogDescription className="leading-relaxed">
            {description}
            {onSave && canSave
              ? " Choose Continue editing to keep working, Discard changes to exit without saving, or save now."
              : " Choose Continue editing to keep working, or Discard changes to exit without saving."}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter className="mt-3 flex-wrap gap-2.5 p-0.5 sm:flex-nowrap sm:justify-end">
          <AlertDialogCancel onClick={onContinue}>Continue editing</AlertDialogCancel>
          <Button variant="destructive" onClick={onDiscard}>
            Discard changes
          </Button>
          {onSave && canSave && <AlertDialogAction onClick={onSave}>{saveLabel}</AlertDialogAction>}
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
