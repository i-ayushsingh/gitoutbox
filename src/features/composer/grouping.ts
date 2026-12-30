// Pure deterministic commit grouping engine and reducer for the
// Visual Batch Commit Builder (Phase 4F.3).
// All operations are purely local and never touch Git or SQLite.

import type { ChangeType, QueueItemFile } from "../../lib/ipc";
import { expandTemplate, expandTemplateSingle } from "../../lib/templates";
import {
  assembleCommitMessage,
  createMessageDraftFromRaw,
  emptyMessageDraft,
  type MessageDraft,
  validateCommitMessage,
} from "./commitMessage";

export type GroupingStrategy = "manual" | "one-per-file" | "directory" | "extension" | "status";

export interface GroupingStrategyInfo {
  id: GroupingStrategy;
  label: string;
  rule: string;
}

export const GROUPING_STRATEGIES: GroupingStrategyInfo[] = [
  {
    id: "manual",
    label: "Manual",
    rule: "Start with empty or custom groups you organize yourself.",
  },
  {
    id: "one-per-file",
    label: "One per file",
    rule: "Creates one draft commit per eligible file, named after the file.",
  },
  {
    id: "directory",
    label: "By directory",
    rule: "Groups files by their top-level directory. Root-level files go into (root).",
  },
  {
    id: "extension",
    label: "By extension",
    rule: "Groups files by lowercase file extension. Dotfiles go into (dotfiles); extensionless into (no extension).",
  },
  {
    id: "status",
    label: "By change status",
    rule: "Groups files into Modified, New untracked, Deleted, and Renamed groups.",
  },
];

export interface ProposedGroup {
  id: string;
  message: MessageDraft;
  files: QueueItemFile[];
  collapsed: boolean;
}

export interface BuilderState {
  /** Immutable original eligible file scope passed into the builder session. */
  scopeFiles: QueueItemFile[];
  groups: ProposedGroup[];
  selectedGroupId: string | null;
  selectedUnassigned: Set<string>;
  nextGroupSeq: number;
  dirty: boolean;
}

export interface GroupValidation {
  groupId: string;
  errors: string[];
  warnings: string[];
  expandedMessage: string;
}

export interface BuilderValidation {
  totalFiles: number;
  assignedCount: number;
  unassignedCount: number;
  groupCount: number;
  invalidGroupCount: number;
  duplicatePaths: string[];
  conflictingPaths: string[];
  missingPaths: string[];
  groupResults: Map<string, GroupValidation>;
  canSave: boolean;
}

function splitPath(relPath: string): { dir: string; filename: string } {
  const norm = relPath.replaceAll("\\", "/");
  const idx = norm.lastIndexOf("/");
  if (idx < 0) return { dir: "", filename: norm };
  return { dir: norm.slice(0, idx), filename: norm.slice(idx + 1) };
}

export function directoryGroupKey(relPath: string): string {
  const norm = relPath.replaceAll("\\", "/");
  const idx = norm.indexOf("/");
  if (idx < 0) return "(root)";
  return norm.slice(0, idx);
}

export function extensionGroupKey(relPath: string): string {
  const { filename } = splitPath(relPath);
  if (filename.startsWith(".") && filename.indexOf(".", 1) === -1) {
    return "(dotfiles)";
  }
  const dot = filename.lastIndexOf(".");
  if (dot <= 0 || dot === filename.length - 1) {
    return "(no extension)";
  }
  return `.${filename.slice(dot + 1).toLowerCase()}`;
}

export function statusGroupKey(changeType: ChangeType): string {
  switch (changeType) {
    case "modified":
      return "Modified files";
    case "untracked":
      return "New untracked files";
    case "deleted":
      return "Deleted files";
    case "renamed":
      return "Renamed files";
  }
}

const KNOWN_DOC_FILES = new Set([
  "readme.md",
  "readme",
  "changelog.md",
  "contributing.md",
  "code_of_conduct.md",
  "security.md",
  "license",
  "license.md",
]);

const KNOWN_CONFIG_FILES = new Set([
  "package.json",
  "package-lock.json",
  "cargo.toml",
  "cargo.lock",
  "tsconfig.json",
  "vite.config.ts",
  "vite.config.js",
  "biome.json",
  "eslint.config.js",
  "eslint.config.mjs",
  ".gitignore",
  ".editorconfig",
  ".gitattributes",
  "dockerfile",
  "makefile",
]);

function describeSingleFileSuggestion(file: QueueItemFile, displayName: string): string {
  const { filename } = splitPath(file.path);
  const lower = filename.toLowerCase();

  if (file.change_type === "renamed" && file.original_path) {
    const oldName = splitPath(file.original_path).filename;
    return `refactor: rename ${oldName} to ${filename}`;
  }
  if (KNOWN_DOC_FILES.has(lower)) {
    const verb =
      file.change_type === "untracked"
        ? "add"
        : file.change_type === "deleted"
          ? "remove"
          : "update";
    return `docs: ${verb} ${displayName}`;
  }
  if (KNOWN_CONFIG_FILES.has(lower)) {
    const verb =
      file.change_type === "untracked"
        ? "add"
        : file.change_type === "deleted"
          ? "remove"
          : "update";
    return `chore: ${verb} ${displayName}`;
  }
  switch (file.change_type) {
    case "untracked":
      return `feat: add ${displayName}`;
    case "deleted":
      return `chore: remove ${displayName}`;
    case "renamed":
      return `refactor: rename ${displayName}`;
    default:
      return `chore: update ${displayName}`;
  }
}

function summarizeGroupVerb(files: QueueItemFile[]): string {
  const statuses = new Set(files.map((f) => f.change_type));
  if (statuses.size === 1) {
    const only = files[0].change_type;
    if (only === "untracked") return "add";
    if (only === "deleted") return "remove";
    if (only === "renamed") return "rename";
  }
  return "update";
}

function suggestedTitleForDirectory(dirKey: string, groupFiles: QueueItemFile[]): string {
  if (groupFiles.length === 1) {
    return describeSingleFileSuggestion(groupFiles[0], groupFiles[0].path);
  }
  const verb = summarizeGroupVerb(groupFiles);
  if (dirKey === "(root)") {
    const allDocs = groupFiles.every((f) =>
      KNOWN_DOC_FILES.has(splitPath(f.path).filename.toLowerCase()),
    );
    if (allDocs) return `docs: ${verb} ${groupFiles.length} root docs`;
    const allConfig = groupFiles.every((f) =>
      KNOWN_CONFIG_FILES.has(splitPath(f.path).filename.toLowerCase()),
    );
    if (allConfig) return `chore: ${verb} ${groupFiles.length} root config files`;
    return `chore: ${verb} ${groupFiles.length} root files`;
  }
  const scope = dirKey.toLowerCase().replace(/[^a-z0-9-]/g, "-");
  const type = verb === "add" ? "feat" : verb === "rename" ? "refactor" : "chore";
  return `${type}(${scope}): ${verb} ${groupFiles.length} files in ${dirKey}`;
}

function suggestedTitleForExtension(extKey: string, groupFiles: QueueItemFile[]): string {
  if (groupFiles.length === 1) {
    return describeSingleFileSuggestion(groupFiles[0], splitPath(groupFiles[0].path).filename);
  }
  const verb = summarizeGroupVerb(groupFiles);
  if (extKey === "(dotfiles)") return `chore: ${verb} ${groupFiles.length} dotfiles`;
  if (extKey === "(no extension)") return `chore: ${verb} ${groupFiles.length} extensionless files`;
  const clean = extKey.slice(1);
  return `chore(${clean}): ${verb} ${groupFiles.length} ${extKey} files`;
}

function suggestedTitleForStatus(statusKey: string, groupFiles: QueueItemFile[]): string {
  if (groupFiles.length === 1) {
    return describeSingleFileSuggestion(groupFiles[0], splitPath(groupFiles[0].path).filename);
  }
  const n = groupFiles.length;
  switch (statusKey) {
    case "Modified files":
      return `chore: update ${n} modified files`;
    case "New untracked files":
      return `feat: add ${n} new files`;
    case "Deleted files":
      return `chore: remove ${n} deleted files`;
    case "Renamed files":
      return `refactor: rename ${n} files`;
    default:
      return `chore: update ${n} files`;
  }
}

export function makeGroupId(seq: number): string {
  return `grp-${seq}`;
}

/**
 * Generates deterministic proposed commit groups without mutating existing state.
 * Locked/assigned paths are excluded before calling if supplied.
 */
export function buildAutoGroups(
  files: QueueItemFile[],
  strategy: GroupingStrategy,
  options?: {
    lockedPaths?: Set<string>;
    templateText?: string;
    repoName?: string;
    branch?: string;
    startSeq?: number;
  },
): { groups: ProposedGroup[]; nextSeq: number } {
  const locked = options?.lockedPaths;
  const eligible = locked ? files.filter((f) => !locked.has(f.path)) : [...files];
  let seq = options?.startSeq ?? 1;

  if (strategy === "manual" || eligible.length === 0) {
    return { groups: [], nextSeq: seq };
  }

  const ctx = { repo: options?.repoName ?? "", branch: options?.branch ?? "main" };

  if (strategy === "one-per-file") {
    // Disambiguate duplicate filenames in different directories.
    const filenameCounts = new Map<string, number>();
    for (const f of eligible) {
      const { filename } = splitPath(f.path);
      filenameCounts.set(filename, (filenameCounts.get(filename) ?? 0) + 1);
    }
    const groups = eligible
      .slice()
      .sort((a, b) => a.path.localeCompare(b.path))
      .map((file) => {
        const { dir, filename } = splitPath(file.path);
        const dup = (filenameCounts.get(filename) ?? 0) > 1;
        const displayName = dup && dir ? `${dir}/${filename}` : filename;
        const rawMsg = options?.templateText?.trim()
          ? expandTemplateSingle(options.templateText, file.path, ctx)
          : describeSingleFileSuggestion(file, displayName);
        return {
          id: makeGroupId(seq++),
          message: createMessageDraftFromRaw(rawMsg),
          files: [file],
          collapsed: false,
        };
      });
    return { groups, nextSeq: seq };
  }

  const buckets = new Map<string, QueueItemFile[]>();
  for (const f of eligible) {
    const key =
      strategy === "directory"
        ? directoryGroupKey(f.path)
        : strategy === "extension"
          ? extensionGroupKey(f.path)
          : statusGroupKey(f.change_type);
    const list = buckets.get(key) ?? [];
    list.push(f);
    buckets.set(key, list);
  }

  const sortedKeys = [...buckets.keys()].sort((a, b) => {
    const aSpecial = a.startsWith("(");
    const bSpecial = b.startsWith("(");
    if (aSpecial !== bSpecial) return aSpecial ? 1 : -1;
    return a.localeCompare(b);
  });

  const groups: ProposedGroup[] = sortedKeys.map((key) => {
    const groupFiles = (buckets.get(key) ?? []).sort((a, b) => a.path.localeCompare(b.path));
    const fallbackTitle =
      strategy === "directory"
        ? suggestedTitleForDirectory(key, groupFiles)
        : strategy === "extension"
          ? suggestedTitleForExtension(key, groupFiles)
          : suggestedTitleForStatus(key, groupFiles);
    const rawMsg = options?.templateText?.trim()
      ? expandTemplate(options.templateText, groupFiles, ctx)
      : fallbackTitle;
    return {
      id: makeGroupId(seq++),
      message: createMessageDraftFromRaw(rawMsg),
      files: groupFiles,
      collapsed: false,
    };
  });

  return { groups, nextSeq: seq };
}

export function createInitialBuilderState(files: QueueItemFile[]): BuilderState {
  const seen = new Set<string>();
  const deduped: QueueItemFile[] = [];
  for (const f of files) {
    if (seen.has(f.path)) continue;
    seen.add(f.path);
    deduped.push(f);
  }
  return {
    scopeFiles: deduped,
    groups: [],
    selectedGroupId: null,
    selectedUnassigned: new Set(),
    nextGroupSeq: 1,
    dirty: false,
  };
}

export function getAssignedPathSet(groups: ProposedGroup[]): Set<string> {
  const out = new Set<string>();
  for (const g of groups) {
    for (const f of g.files) out.add(f.path);
  }
  return out;
}

export function getUnassignedFiles(state: BuilderState): QueueItemFile[] {
  const assigned = getAssignedPathSet(state.groups);
  return state.scopeFiles.filter((f) => !assigned.has(f.path));
}

export type BuilderAction =
  | { type: "create_group"; files?: QueueItemFile[]; title?: string }
  | { type: "delete_group"; groupId: string }
  | { type: "select_group"; groupId: string | null }
  | { type: "toggle_group_collapsed"; groupId: string }
  | { type: "update_group_message"; groupId: string; message: MessageDraft }
  | { type: "assign_files"; groupId: string; files: QueueItemFile[] }
  | { type: "unassign_files"; paths: string[] }
  | { type: "reorder_group"; fromIndex: number; toIndex: number }
  | { type: "merge_groups"; sourceGroupId: string; targetGroupId: string }
  | { type: "toggle_unassigned_select"; path: string }
  | { type: "set_unassigned_selection"; paths: string[] }
  | { type: "clear_unassigned_selection" }
  | { type: "apply_auto_groups"; groups: ProposedGroup[]; nextSeq: number }
  | { type: "mark_clean" };

export function builderReducer(state: BuilderState, action: BuilderAction): BuilderState {
  switch (action.type) {
    case "create_group": {
      const id = makeGroupId(state.nextGroupSeq);
      const initialFiles = action.files ?? [];
      const movingPaths = new Set(initialFiles.map((f) => f.path));

      // Remove moved files from any existing group to uphold single-membership invariant.
      const updatedGroups = state.groups.map((g) => ({
        ...g,
        files: g.files.filter((f) => !movingPaths.has(f.path)),
      }));

      const nextGroup: ProposedGroup = {
        id,
        message: action.title ? createMessageDraftFromRaw(action.title) : emptyMessageDraft(),
        files: initialFiles,
        collapsed: false,
      };
      const nextSelectedUnassigned = new Set(state.selectedUnassigned);
      for (const p of movingPaths) nextSelectedUnassigned.delete(p);

      return {
        ...state,
        groups: [...updatedGroups, nextGroup],
        selectedGroupId: id,
        selectedUnassigned: nextSelectedUnassigned,
        nextGroupSeq: state.nextGroupSeq + 1,
        dirty: true,
      };
    }

    case "delete_group": {
      const remaining = state.groups.filter((g) => g.id !== action.groupId);
      const selectedGroupId =
        state.selectedGroupId === action.groupId
          ? (remaining[0]?.id ?? null)
          : state.selectedGroupId;
      return {
        ...state,
        groups: remaining,
        selectedGroupId,
        dirty: true,
      };
    }

    case "select_group":
      return { ...state, selectedGroupId: action.groupId };

    case "toggle_group_collapsed":
      return {
        ...state,
        groups: state.groups.map((g) =>
          g.id === action.groupId ? { ...g, collapsed: !g.collapsed } : g,
        ),
      };

    case "update_group_message":
      return {
        ...state,
        groups: state.groups.map((g) =>
          g.id === action.groupId ? { ...g, message: action.message } : g,
        ),
        dirty: true,
      };

    case "assign_files": {
      if (action.files.length === 0) return state;
      const targetExists = state.groups.some((g) => g.id === action.groupId);
      if (!targetExists) return state;

      const movingPaths = new Set(action.files.map((f) => f.path));
      const uniqueMoving: QueueItemFile[] = [];
      const added = new Set<string>();
      for (const f of action.files) {
        if (added.add(f.path)) uniqueMoving.push(f);
      }

      const groups = state.groups.map((g) => {
        if (g.id === action.groupId) {
          const kept = g.files.filter((f) => !movingPaths.has(f.path));
          return { ...g, files: [...kept, ...uniqueMoving] };
        }
        return { ...g, files: g.files.filter((f) => !movingPaths.has(f.path)) };
      });

      const nextSelectedUnassigned = new Set(state.selectedUnassigned);
      for (const p of movingPaths) nextSelectedUnassigned.delete(p);

      return {
        ...state,
        groups,
        selectedUnassigned: nextSelectedUnassigned,
        dirty: true,
      };
    }

    case "unassign_files": {
      if (action.paths.length === 0) return state;
      const drop = new Set(action.paths);
      return {
        ...state,
        groups: state.groups.map((g) => ({
          ...g,
          files: g.files.filter((f) => !drop.has(f.path)),
        })),
        dirty: true,
      };
    }

    case "reorder_group": {
      const { fromIndex, toIndex } = action;
      if (
        fromIndex === toIndex ||
        fromIndex < 0 ||
        toIndex < 0 ||
        fromIndex >= state.groups.length ||
        toIndex >= state.groups.length
      ) {
        return state;
      }
      const next = [...state.groups];
      const [moved] = next.splice(fromIndex, 1);
      next.splice(toIndex, 0, moved);
      return { ...state, groups: next, dirty: true };
    }

    case "merge_groups": {
      if (action.sourceGroupId === action.targetGroupId) return state;
      const src = state.groups.find((g) => g.id === action.sourceGroupId);
      const dst = state.groups.find((g) => g.id === action.targetGroupId);
      if (!src || !dst) return state;

      const existingPaths = new Set(dst.files.map((f) => f.path));
      const mergedFiles = [...dst.files, ...src.files.filter((f) => !existingPaths.has(f.path))];

      const groups = state.groups
        .filter((g) => g.id !== src.id)
        .map((g) => (g.id === dst.id ? { ...g, files: mergedFiles } : g));

      return {
        ...state,
        groups,
        selectedGroupId: dst.id,
        dirty: true,
      };
    }

    case "toggle_unassigned_select": {
      const next = new Set(state.selectedUnassigned);
      if (next.has(action.path)) next.delete(action.path);
      else next.add(action.path);
      return { ...state, selectedUnassigned: next };
    }

    case "set_unassigned_selection":
      return { ...state, selectedUnassigned: new Set(action.paths) };

    case "clear_unassigned_selection":
      return { ...state, selectedUnassigned: new Set() };

    case "apply_auto_groups":
      return {
        ...state,
        groups: action.groups,
        selectedGroupId: action.groups[0]?.id ?? null,
        selectedUnassigned: new Set(),
        nextGroupSeq: action.nextSeq,
        dirty: true,
      };

    case "mark_clean":
      return { ...state, dirty: false };
  }
}

export function validateBuilderState(
  state: BuilderState,
  options: {
    repoName: string;
    branch: string | null;
    livePaths?: Set<string>;
    assignedElsewhere?: Set<string>;
  },
): BuilderValidation {
  const seenCounts = new Map<string, number>();
  const conflictingSet = new Set<string>();
  const missingSet = new Set<string>();
  const groupResults = new Map<string, GroupValidation>();

  const ctx = { repo: options.repoName, branch: options.branch ?? "main" };
  let invalidGroupCount = 0;

  for (const g of state.groups) {
    const rawMsg = assembleCommitMessage(g.message);
    const expanded = expandTemplate(rawMsg, g.files, ctx);
    const msgCheck = validateCommitMessage(g.message, expanded, g.files.length);
    const errors = [...msgCheck.errors];
    const warnings = [...msgCheck.warnings];

    if (g.files.length === 0) {
      if (!errors.some((e) => e.includes("at least one file"))) {
        errors.push("Empty group — add at least one file or delete this group.");
      }
    }

    for (const f of g.files) {
      seenCounts.set(f.path, (seenCounts.get(f.path) ?? 0) + 1);
      if (options.assignedElsewhere?.has(f.path)) {
        conflictingSet.add(f.path);
        errors.push(`"${f.path}" is already assigned to another draft.`);
      }
      if (options.livePaths && !options.livePaths.has(f.path)) {
        missingSet.add(f.path);
        errors.push(`"${f.path}" is no longer present in the working tree.`);
      }
    }

    if (errors.length > 0) invalidGroupCount += 1;
    groupResults.set(g.id, { groupId: g.id, errors, warnings, expandedMessage: expanded });
  }

  const duplicatePaths = [...seenCounts.entries()].filter(([, count]) => count > 1).map(([p]) => p);

  const assignedCount = [...seenCounts.keys()].length;
  const totalFiles = state.scopeFiles.length;
  const unassignedCount = Math.max(0, totalFiles - assignedCount);

  const canSave =
    state.groups.length > 0 &&
    invalidGroupCount === 0 &&
    duplicatePaths.length === 0 &&
    conflictingSet.size === 0 &&
    missingSet.size === 0 &&
    Boolean(options.branch?.trim());

  return {
    totalFiles,
    assignedCount,
    unassignedCount,
    groupCount: state.groups.length,
    invalidGroupCount,
    duplicatePaths,
    conflictingPaths: [...conflictingSet],
    missingPaths: [...missingSet],
    groupResults,
    canSave,
  };
}
