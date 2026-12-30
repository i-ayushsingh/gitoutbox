// Pure commit message formatting, parsing, and validation utilities.
// Supports both Freeform and Conventional Commits without forcing conversion
// or silently discarding user-entered text.

export const CONVENTIONAL_TYPES = [
  "feat",
  "fix",
  "docs",
  "style",
  "refactor",
  "perf",
  "test",
  "build",
  "ci",
  "chore",
  "revert",
] as const;

export type ConventionalType = (typeof CONVENTIONAL_TYPES)[number];
export type MessageMode = "freeform" | "conventional";

export const KNOWN_TEMPLATE_VARS = new Set([
  "filename",
  "stem",
  "extension",
  "directory",
  "path",
  "file_count",
  "repo",
  "branch",
]);

export interface MessageDraft {
  mode: MessageMode;
  /** Freeform subject / title line. */
  freeformTitle: string;
  /** Freeform optional body lines. */
  freeformBody: string;
  /** Conventional Commits type (built-in or valid custom). */
  convType: string;
  /** Optional Conventional Commits scope (without parentheses). */
  convScope: string;
  /** Adds `!` after type/scope. */
  convBreaking: boolean;
  /** Conventional Commits short description. */
  convDescription: string;
  /** Optional Conventional Commits body. */
  convBody: string;
  /** Optional `BREAKING CHANGE: ...` footer text. */
  convBreakingFooter: string;
}

export function emptyMessageDraft(mode: MessageMode = "freeform"): MessageDraft {
  return {
    mode,
    freeformTitle: "",
    freeformBody: "",
    convType: "feat",
    convScope: "",
    convBreaking: false,
    convDescription: "",
    convBody: "",
    convBreakingFooter: "",
  };
}

export function createMessageDraftFromRaw(raw: string): MessageDraft {
  const normalized = raw.replaceAll("\r\n", "\n");
  const lines = normalized.split("\n");
  const firstLine = lines[0] ?? "";
  let bodyStart = 1;
  if (lines[1] === "") bodyStart = 2;
  const body = lines.slice(bodyStart).join("\n").trimEnd();
  return {
    ...emptyMessageDraft("freeform"),
    freeformTitle: firstLine,
    freeformBody: body,
  };
}

export function assembleCommitMessage(draft: MessageDraft): string {
  if (draft.mode === "freeform") {
    const title = draft.freeformTitle.trimEnd();
    const body = draft.freeformBody.trimEnd();
    if (!title && !body) return "";
    if (!body) return title;
    return `${title}\n\n${body}`;
  }

  const type = draft.convType.trim();
  const scope = draft.convScope.trim();
  const desc = draft.convDescription.trim();
  const bang = draft.convBreaking ? "!" : "";
  const header = type ? `${type}${scope ? `(${scope})` : ""}${bang}: ${desc}` : desc;

  const sections: string[] = [];
  if (header.trim()) sections.push(header.trimEnd());
  const body = draft.convBody.trimEnd();
  if (body) sections.push(body);
  const breakingNote = draft.convBreakingFooter.trim();
  if (breakingNote) {
    sections.push(`BREAKING CHANGE: ${breakingNote}`);
  }
  return sections.join("\n\n");
}

export function getCommitSubject(draft: MessageDraft): string {
  if (draft.mode === "freeform") return draft.freeformTitle.trimEnd();
  const type = draft.convType.trim();
  const scope = draft.convScope.trim();
  const bang = draft.convBreaking ? "!" : "";
  const desc = draft.convDescription.trim();
  if (!type) return desc;
  return `${type}${scope ? `(${scope})` : ""}${bang}: ${desc}`;
}

export type ParseResult = { ok: true; draft: MessageDraft } | { ok: false; reason: string };

const CONVENTIONAL_HEADER_RE = /^([a-z][a-z0-9-]*)(?:\(([^()\r\n]+)\))?(!)?:\s*(.*)$/i;

/**
 * Safely switches between Freeform and Conventional mode without dropping content.
 * Returns `{ ok: false, reason }` if freeform input cannot be parsed cleanly.
 */
export function switchMessageMode(draft: MessageDraft, target: MessageMode): ParseResult {
  if (draft.mode === target) return { ok: true, draft };

  if (target === "freeform") {
    const assembled = assembleCommitMessage(draft);
    return {
      ok: true,
      draft: {
        ...draft,
        ...createMessageDraftFromRaw(assembled),
        mode: "freeform",
      },
    };
  }

  const title = draft.freeformTitle.trim();
  if (!title) {
    return {
      ok: true,
      draft: {
        ...draft,
        mode: "conventional",
        convBody: draft.freeformBody,
      },
    };
  }

  const match = CONVENTIONAL_HEADER_RE.exec(title);
  if (!match) {
    return {
      ok: false,
      reason:
        'Title does not match "type(scope): description". Freeform text was preserved — switch manually or adjust the title format first.',
    };
  }

  const [, rawType, rawScope, bang, rawDesc] = match;
  let body = draft.freeformBody;
  let breakingFooter = "";
  const footerMatch = /\n\nBREAKING CHANGE:\s*([\s\S]+)$/.exec(body);
  if (footerMatch) {
    breakingFooter = footerMatch[1].trim();
    body = body.slice(0, footerMatch.index).trimEnd();
  }

  return {
    ok: true,
    draft: {
      ...draft,
      mode: "conventional",
      convType: rawType.toLowerCase(),
      convScope: rawScope?.trim() ?? "",
      convBreaking: Boolean(bang) || Boolean(breakingFooter),
      convDescription: rawDesc.trim(),
      convBody: body,
      convBreakingFooter: breakingFooter,
    },
  };
}

export function findUnresolvedTemplateVars(text: string): string[] {
  const unknown: string[] = [];
  const seen = new Set<string>();
  const re = /\{([a-zA-Z0-9_]+)\}/g;
  let m = re.exec(text);
  while (m) {
    const name = m[1];
    if (!KNOWN_TEMPLATE_VARS.has(name) && !seen.has(name)) {
      seen.add(name);
      unknown.push(name);
    }
    m = re.exec(text);
  }
  return unknown;
}

export interface MessageValidation {
  errors: string[];
  warnings: string[];
  subjectLength: number;
}

export const SOFT_TITLE_LIMIT = 72;
export const RECOMMENDED_TITLE_LIMIT = 50;

export function validateCommitMessage(
  draft: MessageDraft,
  expandedMessage: string,
  fileCount: number,
): MessageValidation {
  const errors: string[] = [];
  const warnings: string[] = [];
  const subject = expandedMessage.split("\n")[0]?.trim() ?? "";

  if (fileCount === 0) {
    errors.push("Select at least one file to include in this draft.");
  }

  if (draft.mode === "conventional") {
    const type = draft.convType.trim();
    if (!type) {
      errors.push("Conventional Commit type is required (e.g. feat, fix, chore).");
    } else if (!/^[a-z][a-z0-9-]*$/i.test(type)) {
      errors.push(
        "Commit type must start with a letter and contain only letters, digits, or hyphens.",
      );
    }
    if (!draft.convDescription.trim()) {
      errors.push("Commit description is required.");
    }
  } else if (!expandedMessage.trim() || !subject) {
    errors.push("Commit title cannot be empty.");
  }

  if (subject.length > SOFT_TITLE_LIMIT) {
    warnings.push(
      `Title is ${subject.length} characters (conventional guidance recommends ≤ ${SOFT_TITLE_LIMIT}).`,
    );
  }

  const unknownVars = findUnresolvedTemplateVars(expandedMessage);
  if (unknownVars.length > 0) {
    warnings.push(
      `Unrecognized template variable${unknownVars.length === 1 ? "" : "s"} will stay literal: ${unknownVars.map((v) => `{${v}}`).join(", ")}`,
    );
  }

  return { errors, warnings, subjectLength: subject.length };
}

export function isMessageDraftDirty(current: MessageDraft, initial: MessageDraft): boolean {
  return (
    current.mode !== initial.mode ||
    current.freeformTitle !== initial.freeformTitle ||
    current.freeformBody !== initial.freeformBody ||
    current.convType !== initial.convType ||
    current.convScope !== initial.convScope ||
    current.convBreaking !== initial.convBreaking ||
    current.convDescription !== initial.convDescription ||
    current.convBody !== initial.convBody ||
    current.convBreakingFooter !== initial.convBreakingFooter
  );
}
