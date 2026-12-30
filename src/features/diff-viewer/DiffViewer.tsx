import {
  AlertTriangle,
  ArrowRight,
  Check,
  ChevronDown,
  ChevronUp,
  Columns2,
  Copy,
  FileCode2,
  FileQuestion,
  FileWarning,
  Rows3,
  Space,
  WrapText,
} from "lucide-react";
import { memo, useEffect, useMemo, useRef, useState } from "react";
import {
  Badge,
  Button,
  EmptyState,
  ErrorState,
  IconButton,
  LoadingState,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "../../components/ui";
import type { DiffCompareSource, DiffLine, FileDiff } from "../../lib/ipc";
import { cn } from "../../lib/utils";
import { detectLanguage, TOKEN_CLASS, tokenizeLine } from "./syntaxHighlight";
import { computeWordDiff, type WordSegment } from "./wordDiff";

export type DiffViewMode = "unified" | "split";

interface SplitRow {
  left: DiffLine | null;
  right: DiffLine | null;
  oldWordSegments?: WordSegment[];
  newWordSegments?: WordSegment[];
  isChangeStart: boolean;
}

interface UnifiedRow {
  line: DiffLine;
  wordSegments?: WordSegment[];
  isChangeStart: boolean;
}

const SOURCE_LABELS: Record<string, string> = {
  worktree_vs_index: "Working tree vs index",
  index_vs_head: "Index vs HEAD",
  worktree_vs_head: "Working tree vs HEAD",
  untracked_new: "New untracked file",
  deleted: "Deleted from working tree",
  snapshot_vs_worktree: "Immutable snapshot vs working tree",
};

function buildSplitRows(lines: DiffLine[]): { rows: SplitRow[]; changeIndices: number[] } {
  const rows: SplitRow[] = [];
  const changeIndices: number[] = [];
  let i = 0;

  while (i < lines.length) {
    const cur = lines[i];
    if (cur.kind === "context") {
      rows.push({ left: cur, right: cur, isChangeStart: false });
      i += 1;
      continue;
    }

    const removes: DiffLine[] = [];
    const adds: DiffLine[] = [];
    while (i < lines.length && lines[i].kind === "remove") {
      removes.push(lines[i]);
      i += 1;
    }
    while (i < lines.length && lines[i].kind === "add") {
      adds.push(lines[i]);
      i += 1;
    }

    const max = Math.max(removes.length, adds.length);
    for (let k = 0; k < max; k += 1) {
      const left = removes[k] ?? null;
      const right = adds[k] ?? null;
      const isChangeStart = k === 0;
      if (isChangeStart) changeIndices.push(rows.length);
      if (left && right) {
        const wd = computeWordDiff(left.content, right.content);
        rows.push({
          left,
          right,
          oldWordSegments: wd.oldSegments,
          newWordSegments: wd.newSegments,
          isChangeStart,
        });
      } else {
        rows.push({ left, right, isChangeStart });
      }
    }
  }

  return { rows, changeIndices };
}

function buildUnifiedRows(lines: DiffLine[]): { rows: UnifiedRow[]; changeIndices: number[] } {
  const rows: UnifiedRow[] = [];
  const changeIndices: number[] = [];
  let i = 0;
  let inChange = false;

  while (i < lines.length) {
    const cur = lines[i];
    if (cur.kind === "context") {
      inChange = false;
      rows.push({ line: cur, isChangeStart: false });
      i += 1;
      continue;
    }

    // Pair adjacent single remove/add blocks for inline word highlighting.
    const removes: DiffLine[] = [];
    const adds: DiffLine[] = [];
    const blockStart = i;
    while (i < lines.length && lines[i].kind === "remove") {
      removes.push(lines[i]);
      i += 1;
    }
    while (i < lines.length && lines[i].kind === "add") {
      adds.push(lines[i]);
      i += 1;
    }

    if (!inChange) {
      changeIndices.push(rows.length);
      inChange = true;
    }

    if (removes.length === 1 && adds.length === 1 && i - blockStart === 2) {
      const wd = computeWordDiff(removes[0].content, adds[0].content);
      rows.push({ line: removes[0], wordSegments: wd.oldSegments, isChangeStart: true });
      rows.push({ line: adds[0], wordSegments: wd.newSegments, isChangeStart: false });
    } else {
      for (const r of removes) rows.push({ line: r, isChangeStart: false });
      for (const a of adds) rows.push({ line: a, isChangeStart: false });
    }
  }

  return { rows, changeIndices };
}

function renderVisibleWhitespace(text: string, showWhitespace: boolean): string {
  if (!showWhitespace) return text;
  return text.replaceAll(" ", "·").replaceAll("\t", "→ ");
}

const CodeContent = memo(function CodeContent({
  content,
  wordSegments,
  lang,
  showWhitespace,
  highlightTone,
}: {
  content: string;
  wordSegments?: WordSegment[];
  lang: ReturnType<typeof detectLanguage>;
  showWhitespace: boolean;
  highlightTone: "add" | "remove" | "context";
}) {
  if (wordSegments && highlightTone !== "context") {
    const bgClass =
      highlightTone === "add" ? "bg-[var(--color-word-add)]" : "bg-[var(--color-word-remove)]";
    return (
      <>
        {wordSegments.map((seg, idx) => (
          <span
            // biome-ignore lint/suspicious/noArrayIndexKey: ordered immutable word diff segments
            key={idx}
            className={seg.changed ? cn("rounded-[2px] px-[1px]", bgClass) : undefined}
          >
            {renderVisibleWhitespace(seg.text, showWhitespace)}
          </span>
        ))}
      </>
    );
  }

  const tokens = tokenizeLine(content, lang);
  return (
    <>
      {tokens.map((tok, idx) => (
        <span
          // biome-ignore lint/suspicious/noArrayIndexKey: ordered immutable syntax tokens
          key={idx}
          className={TOKEN_CLASS[tok.type] || undefined}
        >
          {renderVisibleWhitespace(tok.text, showWhitespace)}
        </span>
      ))}
    </>
  );
});

export function DiffViewer({
  diff,
  loading,
  error,
  selectedPath,
  compareSource,
  onCompareSourceChange,
  onRetry,
}: {
  diff: FileDiff | null;
  loading: boolean;
  error: string | null;
  selectedPath: string | null;
  compareSource?: DiffCompareSource;
  onCompareSourceChange?: (src: DiffCompareSource | undefined) => void;
  onRetry?: () => void;
}) {
  const [viewMode, setViewMode] = useState<DiffViewMode>("unified");
  const [wrapLines, setWrapLines] = useState(false);
  const [showWhitespace, setShowWhitespace] = useState(false);
  const [copiedPath, setCopiedPath] = useState(false);
  const [activeChangeIdx, setActiveChangeIdx] = useState(0);
  const [prevResetKey, setPrevResetKey] = useState("");
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const resetKey = `${selectedPath ?? ""}|${diff?.comparison_source ?? ""}`;
  if (resetKey !== prevResetKey) {
    setPrevResetKey(resetKey);
    if (activeChangeIdx !== 0) setActiveChangeIdx(0);
    if (scrollRef.current) scrollRef.current.scrollTop = 0;
  }

  useEffect(() => {
    return () => {
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    };
  }, []);

  const lang = useMemo(
    () => detectLanguage(diff?.path ?? selectedPath ?? ""),
    [diff?.path, selectedPath],
  );

  const allHunkData = useMemo(() => {
    if (diff?.status !== "ok") return [];
    return diff.hunks.map((hunk) => ({
      hunk,
      unified: buildUnifiedRows(hunk.lines),
      split: buildSplitRows(hunk.lines),
    }));
  }, [diff]);

  const totalChanges = useMemo(() => {
    let count = 0;
    for (const h of allHunkData) {
      count +=
        viewMode === "unified" ? h.unified.changeIndices.length : h.split.changeIndices.length;
    }
    return count;
  }, [allHunkData, viewMode]);

  const jumpToChange = (delta: number) => {
    if (totalChanges === 0 || !scrollRef.current) return;
    const next = (activeChangeIdx + delta + totalChanges) % totalChanges;
    setActiveChangeIdx(next);
    const markers = scrollRef.current.querySelectorAll<HTMLElement>('[data-diff-change="true"]');
    const target = markers[next];
    if (target && typeof target.scrollIntoView === "function") {
      target.scrollIntoView({ block: "center", behavior: "auto" });
    }
  };

  const handleCopyPath = () => {
    const value = diff?.path ?? selectedPath;
    if (!value) return;
    navigator.clipboard?.writeText(value).catch(() => {});
    setCopiedPath(true);
    if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    copyTimerRef.current = setTimeout(() => setCopiedPath(false), 1500);
  };

  if (!selectedPath) {
    return (
      <div className="flex h-full flex-col items-center justify-center p-8 text-center">
        <EmptyState
          icon={FileCode2}
          title="Select a file to inspect"
          hint="Click a changed filename to preview its read-only diff. Checkboxes stay separate for drafting."
        />
      </div>
    );
  }

  const filename = selectedPath.split("/").pop() ?? selectedPath;
  const sourceLabel =
    SOURCE_LABELS[diff?.comparison_source ?? ""] ?? "Live working-tree comparison";
  const hasRenderableDiff = Boolean(diff && diff.status === "ok" && !diff.is_empty_file);
  const activeBaseline = compareSource ?? diff?.comparison_source;

  return (
    <div className="flex h-full min-h-0 flex-col bg-[var(--color-surface)]">
      {/* Diff Toolbar */}
      <div className="flex min-h-[var(--size-toolbar)] shrink-0 flex-wrap items-center justify-between gap-2 border-b border-[var(--color-border-subtle)] bg-[var(--color-sidebar-secondary)] px-3.5 py-1.5">
        <div className="flex min-w-0 flex-1 items-center gap-2">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <span
                title={selectedPath}
                className="truncate font-[family-name:var(--font-mono)] text-[13px] font-medium text-[var(--color-text)]"
              >
                {filename}
              </span>
              {diff && diff.status === "ok" && (
                <span className="inline-flex shrink-0 items-center gap-1.5 font-[family-name:var(--font-mono)] text-[11px] font-medium tabular-nums">
                  <span className="text-[var(--color-success)]">+{diff.additions}</span>
                  <span className="text-[var(--color-error)]">−{diff.deletions}</span>
                </span>
              )}
              {diff?.line_ending && diff.line_ending !== "none" && (
                <Badge variant="faint" className="hidden xl:inline-flex uppercase">
                  {diff.line_ending}
                </Badge>
              )}
            </div>
            <div className="flex items-center gap-1.5 text-[11px] text-[var(--color-secondary)]">
              <span className="truncate font-[family-name:var(--font-mono)]" title={selectedPath}>
                {selectedPath}
              </span>
              <span aria-hidden="true">·</span>
              <span className="shrink-0">{sourceLabel}</span>
            </div>
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-1">
          {diff?.staged && diff.change_type !== "untracked" && onCompareSourceChange && (
            <fieldset className="mr-1 inline-flex items-center rounded-[7px] border border-[var(--color-border-subtle)] bg-[var(--color-workspace)] p-0.5 text-[11px]">
              <legend className="sr-only">Comparison baseline</legend>
              {(
                [
                  { id: "worktree_vs_index", label: "Unstaged" },
                  { id: "index_vs_head", label: "Staged" },
                  { id: "worktree_vs_head", label: "All vs HEAD" },
                ] as const
              ).map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  aria-pressed={activeBaseline === opt.id}
                  onClick={() => onCompareSourceChange(opt.id)}
                  className={cn(
                    "rounded-[5px] px-2 py-0.5 font-medium transition-colors cursor-pointer",
                    activeBaseline === opt.id
                      ? "bg-[var(--color-control)] text-[var(--color-text)] shadow-[var(--surface-highlight)]"
                      : "text-[var(--color-secondary)] hover:text-[var(--color-text)]",
                  )}
                >
                  {opt.label}
                </button>
              ))}
            </fieldset>
          )}

          {hasRenderableDiff && (
            <>
              {/* Unified / Split Toggle */}
              <fieldset className="inline-flex items-center rounded-[7px] border border-[var(--color-border-subtle)] bg-[var(--color-workspace)] p-0.5">
                <legend className="sr-only">Diff layout</legend>
                <Tooltip>
                  <TooltipTrigger asChild>
                    <button
                      type="button"
                      aria-label="Unified diff view"
                      aria-pressed={viewMode === "unified"}
                      onClick={() => setViewMode("unified")}
                      className={cn(
                        "inline-flex size-6 items-center justify-center rounded-[5px] cursor-pointer",
                        viewMode === "unified"
                          ? "bg-[var(--color-control)] text-[var(--color-text)] shadow-[var(--surface-highlight)]"
                          : "text-[var(--color-secondary)] hover:text-[var(--color-text)]",
                      )}
                    >
                      <Rows3 className="size-3.5" aria-hidden="true" />
                    </button>
                  </TooltipTrigger>
                  <TooltipContent side="bottom">Unified view</TooltipContent>
                </Tooltip>
                <Tooltip>
                  <TooltipTrigger asChild>
                    <button
                      type="button"
                      aria-label="Split diff view"
                      aria-pressed={viewMode === "split"}
                      onClick={() => setViewMode("split")}
                      className={cn(
                        "inline-flex size-6 items-center justify-center rounded-[5px] cursor-pointer",
                        viewMode === "split"
                          ? "bg-[var(--color-control)] text-[var(--color-text)] shadow-[var(--surface-highlight)]"
                          : "text-[var(--color-secondary)] hover:text-[var(--color-text)]",
                      )}
                    >
                      <Columns2 className="size-3.5" aria-hidden="true" />
                    </button>
                  </TooltipTrigger>
                  <TooltipContent side="bottom">Split view</TooltipContent>
                </Tooltip>
              </fieldset>

              <IconButton
                label="Previous change"
                size="icon-sm"
                disabled={totalChanges === 0}
                onClick={() => jumpToChange(-1)}
              >
                <ChevronUp aria-hidden="true" />
              </IconButton>
              <IconButton
                label="Next change"
                size="icon-sm"
                disabled={totalChanges === 0}
                onClick={() => jumpToChange(1)}
              >
                <ChevronDown aria-hidden="true" />
              </IconButton>

              <IconButton
                label={wrapLines ? "Disable line wrapping" : "Wrap long lines"}
                size="icon-sm"
                aria-pressed={wrapLines}
                className={
                  wrapLines ? "bg-[var(--color-selected)] text-[var(--color-accent)]" : undefined
                }
                onClick={() => setWrapLines((v) => !v)}
              >
                <WrapText aria-hidden="true" />
              </IconButton>

              <IconButton
                label={showWhitespace ? "Hide whitespace markers" : "Show whitespace markers"}
                size="icon-sm"
                aria-pressed={showWhitespace}
                className={
                  showWhitespace
                    ? "bg-[var(--color-selected)] text-[var(--color-accent)]"
                    : undefined
                }
                onClick={() => setShowWhitespace((v) => !v)}
              >
                <Space aria-hidden="true" />
              </IconButton>
            </>
          )}

          <IconButton
            label={copiedPath ? "Path copied" : "Copy file path"}
            size="icon-sm"
            onClick={handleCopyPath}
          >
            {copiedPath ? (
              <Check className="text-[var(--color-success)]" aria-hidden="true" />
            ) : (
              <Copy aria-hidden="true" />
            )}
          </IconButton>
        </div>
      </div>

      {/* Rename Banner */}
      {diff?.original_path && (
        <div className="flex shrink-0 items-center gap-2 border-b border-[var(--color-border-subtle)] bg-[color-mix(in_srgb,var(--color-info)_10%,var(--color-surface))] px-4 py-1.5 font-[family-name:var(--font-mono)] text-[12px] text-[var(--color-info)]">
          <span className="truncate" title={diff.original_path}>
            {diff.original_path}
          </span>
          <ArrowRight className="size-3.5 shrink-0" aria-hidden="true" />
          <span className="truncate font-medium text-[var(--color-text)]" title={diff.path}>
            {diff.path}
          </span>
        </div>
      )}

      {/* Read-only comparison disclaimer */}
      {diff?.truncated && (
        <div className="flex shrink-0 items-center gap-2 border-b border-[var(--color-border-subtle)] bg-[color-mix(in_srgb,var(--color-warning)_10%,var(--color-surface))] px-4 py-1.5 text-[12px] text-[var(--color-warning)]">
          <AlertTriangle className="size-3.5 shrink-0" aria-hidden="true" />
          <span>{diff.message ?? "Diff output truncated for responsiveness."}</span>
        </div>
      )}

      {/* Diff Body (Geist Sans for states; JetBrains Mono scoped to code hunks only) */}
      <div ref={scrollRef} className="min-h-0 flex-1 overflow-auto">
        {loading ? (
          <LoadingState label="Loading file diff…" rows={8} />
        ) : error ? (
          <ErrorState title="Diff preview failed" message={error} onRetry={onRetry} />
        ) : !diff ? (
          <EmptyState icon={FileCode2} title="No diff loaded" />
        ) : diff.status === "binary" ? (
          <EmptyState
            icon={FileWarning}
            title="Binary file"
            hint={diff.message ?? "Binary contents are not displayed in the text diff viewer."}
          />
        ) : diff.status === "oversized" ? (
          <EmptyState
            icon={FileWarning}
            title="File exceeds preview limit"
            hint={diff.message ?? "This file is too large for inline preview."}
          />
        ) : diff.status === "unsupported" ? (
          <EmptyState
            icon={AlertTriangle}
            title="Preview unavailable"
            hint={diff.message ?? "This path or encoding cannot be previewed safely."}
          />
        ) : diff.status === "missing" ? (
          <EmptyState
            icon={FileQuestion}
            title="File changed or removed"
            hint={diff.message ?? "Refresh repository status to update the file list."}
            action={
              onRetry && (
                <Button variant="default" size="sm" onClick={onRetry}>
                  Refresh
                </Button>
              )
            }
          />
        ) : diff.status === "error" ? (
          <ErrorState
            title="Could not inspect diff"
            message={diff.message ?? "Git returned an unexpected error."}
            onRetry={onRetry}
          />
        ) : diff.is_empty_file ? (
          <EmptyState
            icon={FileCode2}
            title={diff.change_type === "untracked" ? "Empty new file" : "No textual diff"}
            hint={diff.message ?? "No line changes were detected for this comparison."}
          />
        ) : (
          <div
            className={cn(
              "pb-6 font-[family-name:var(--font-mono)] text-[12.5px] leading-[1.6]",
              viewMode === "split" || wrapLines ? "w-full min-w-0" : "min-w-max",
            )}
          >
            {viewMode === "split" && (
              <div className="sticky top-0 z-20 grid grid-cols-2 divide-x divide-[var(--color-border)] border-b border-[var(--color-border-subtle)] bg-[var(--color-sidebar-secondary)] font-[family-name:var(--font-sans)] text-[11px] font-medium uppercase tracking-[0.05em] text-[var(--color-tertiary)]">
                <div className="px-3 py-1">Original</div>
                <div className="px-3 py-1">Modified</div>
              </div>
            )}
            {allHunkData.map(({ hunk, unified, split }) => (
              <div key={hunk.header}>
                {/* Hunk Header */}
                <div className="sticky top-0 z-10 border-y border-[var(--color-border-subtle)] bg-[var(--color-hunk)] px-4 py-1 text-[11.5px] text-[var(--color-secondary)]">
                  {hunk.header}
                </div>

                {viewMode === "unified" ? (
                  <table
                    aria-label={`Unified diff hunk ${hunk.header}`}
                    className="w-full border-collapse"
                  >
                    <tbody>
                      {unified.rows.map((row, idx) => {
                        const l = row.line;
                        const isAdd = l.kind === "add";
                        const isRem = l.kind === "remove";
                        return (
                          <tr
                            // biome-ignore lint/suspicious/noArrayIndexKey: ordered hunk lines
                            key={`${hunk.header}-${idx}`}
                            data-diff-change={row.isChangeStart ? "true" : undefined}
                            className={cn(
                              isAdd && "bg-[var(--color-diff-add)]",
                              isRem && "bg-[var(--color-diff-remove)]",
                            )}
                          >
                            <td
                              className={cn(
                                "w-11 shrink-0 select-none px-2 text-right align-top tabular-nums",
                                isAdd
                                  ? "text-line-num-add"
                                  : isRem
                                    ? "text-line-num-remove"
                                    : "text-[var(--color-line-number)]",
                              )}
                            >
                              {l.old_line ?? ""}
                            </td>
                            <td
                              className={cn(
                                "w-11 shrink-0 select-none border-r border-[var(--color-border-subtle)] px-2 text-right align-top tabular-nums",
                                isAdd
                                  ? "text-line-num-add"
                                  : isRem
                                    ? "text-line-num-remove"
                                    : "text-[var(--color-line-number)]",
                              )}
                            >
                              {l.new_line ?? ""}
                            </td>
                            <td
                              className={cn(
                                "w-5 shrink-0 select-none text-center align-top font-semibold",
                                isAdd
                                  ? "text-[var(--color-success)]"
                                  : isRem
                                    ? "text-[var(--color-error)]"
                                    : "text-[var(--color-tertiary)]",
                              )}
                            >
                              <span aria-hidden="true">{isAdd ? "+" : isRem ? "−" : " "}</span>
                              <span className="sr-only">
                                {isAdd ? "Added" : isRem ? "Removed" : "Context"}
                              </span>
                            </td>
                            <td
                              className={cn(
                                "w-full px-2 pr-4 text-[var(--color-text)]",
                                wrapLines ? "whitespace-pre-wrap break-all" : "whitespace-pre",
                              )}
                            >
                              <CodeContent
                                content={l.content}
                                wordSegments={row.wordSegments}
                                lang={lang}
                                showWhitespace={showWhitespace}
                                highlightTone={isAdd ? "add" : isRem ? "remove" : "context"}
                              />
                              {l.no_newline && (
                                <span
                                  title="No newline at end of file"
                                  className="ml-2 rounded-[3px] bg-[var(--color-elevated)] px-1 text-[10px] text-[var(--color-warning)]"
                                >
                                  ↵ no newline
                                </span>
                              )}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                ) : (
                  <table
                    aria-label={`Split diff hunk ${hunk.header}`}
                    className="w-full table-fixed border-collapse"
                  >
                    <tbody>
                      {split.rows.map((row, idx) => (
                        <tr
                          // biome-ignore lint/suspicious/noArrayIndexKey: ordered split rows
                          key={`${hunk.header}-s-${idx}`}
                          data-diff-change={row.isChangeStart ? "true" : undefined}
                        >
                          <SplitCell
                            line={row.left}
                            side="left"
                            wordSegments={row.oldWordSegments}
                            lang={lang}
                            wrapLines={wrapLines}
                            showWhitespace={showWhitespace}
                          />
                          <SplitCell
                            line={row.right}
                            side="right"
                            wordSegments={row.newWordSegments}
                            lang={lang}
                            wrapLines={wrapLines}
                            showWhitespace={showWhitespace}
                          />
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

function SplitCell({
  line,
  side,
  wordSegments,
  lang,
  wrapLines,
  showWhitespace,
}: {
  line: DiffLine | null;
  side: "left" | "right";
  wordSegments?: WordSegment[];
  lang: ReturnType<typeof detectLanguage>;
  wrapLines: boolean;
  showWhitespace: boolean;
}) {
  if (!line) {
    return (
      <td
        className={cn(
          "w-1/2 bg-[var(--color-workspace)] opacity-55",
          side === "left" && "border-r border-[var(--color-border)]",
        )}
      />
    );
  }

  const isAdd = line.kind === "add";
  const isRem = line.kind === "remove";
  const num = side === "left" ? line.old_line : line.new_line;

  return (
    <td
      className={cn(
        "w-1/2 p-0 align-top",
        side === "left" && "border-r border-[var(--color-border)]",
        isAdd && "bg-[var(--color-diff-add)]",
        isRem && "bg-[var(--color-diff-remove)]",
      )}
    >
      <div className="flex min-w-0">
        <span
          className={cn(
            "w-10 shrink-0 select-none border-r border-[var(--color-border-subtle)] px-1.5 text-right tabular-nums",
            isAdd
              ? "text-line-num-add"
              : isRem
                ? "text-line-num-remove"
                : "text-[var(--color-line-number)]",
          )}
        >
          {num ?? ""}
        </span>
        <span
          className={cn(
            "w-4 shrink-0 select-none text-center font-semibold",
            isAdd
              ? "text-[var(--color-success)]"
              : isRem
                ? "text-[var(--color-error)]"
                : "text-transparent",
          )}
        >
          <span aria-hidden="true">{isAdd ? "+" : isRem ? "−" : " "}</span>
          <span className="sr-only">{isAdd ? "Added" : isRem ? "Removed" : "Context"}</span>
        </span>
        <span
          className={cn(
            "min-w-0 flex-1 overflow-x-auto px-1.5 pr-3 text-[var(--color-text)]",
            wrapLines ? "whitespace-pre-wrap break-all" : "whitespace-pre",
          )}
        >
          <CodeContent
            content={line.content}
            wordSegments={wordSegments}
            lang={lang}
            showWhitespace={showWhitespace}
            highlightTone={isAdd ? "add" : isRem ? "remove" : "context"}
          />
          {line.no_newline && (
            <span
              title="No newline at end of file"
              className="ml-2 rounded-[3px] bg-[var(--color-elevated)] px-1 text-[10px] text-[var(--color-warning)]"
            >
              ↵
            </span>
          )}
        </span>
      </div>
    </td>
  );
}
