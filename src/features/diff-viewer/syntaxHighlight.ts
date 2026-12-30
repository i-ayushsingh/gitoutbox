/**
 * Zero-dependency, offline, XSS-safe tokenizer for read-only diff highlighting.
 * Emits plain `{ text, type }` segments rendered strictly as React text nodes.
 * Never uses `dangerouslySetInnerHTML` and never fetches external grammars.
 */

export type TokenType = "plain" | "keyword" | "string" | "comment" | "number" | "type";

export interface TokenSegment {
  text: string;
  type: TokenType;
}

const JS_KEYWORDS = new Set([
  "as",
  "async",
  "await",
  "break",
  "case",
  "catch",
  "class",
  "const",
  "continue",
  "default",
  "delete",
  "else",
  "enum",
  "export",
  "extends",
  "false",
  "finally",
  "for",
  "from",
  "function",
  "if",
  "import",
  "in",
  "interface",
  "let",
  "new",
  "null",
  "return",
  "static",
  "switch",
  "this",
  "throw",
  "true",
  "try",
  "type",
  "typeof",
  "undefined",
  "var",
  "void",
  "while",
]);

const RS_KEYWORDS = new Set([
  "as",
  "async",
  "await",
  "break",
  "const",
  "continue",
  "crate",
  "else",
  "enum",
  "extern",
  "false",
  "fn",
  "for",
  "if",
  "impl",
  "in",
  "let",
  "loop",
  "match",
  "mod",
  "move",
  "mut",
  "pub",
  "ref",
  "return",
  "self",
  "Self",
  "static",
  "struct",
  "super",
  "trait",
  "true",
  "type",
  "unsafe",
  "use",
  "where",
  "while",
]);

const PY_KEYWORDS = new Set([
  "and",
  "as",
  "assert",
  "async",
  "await",
  "break",
  "class",
  "continue",
  "def",
  "elif",
  "else",
  "except",
  "False",
  "finally",
  "for",
  "from",
  "if",
  "import",
  "in",
  "is",
  "lambda",
  "None",
  "not",
  "or",
  "pass",
  "raise",
  "return",
  "True",
  "try",
  "while",
  "with",
  "yield",
]);

const GO_KEYWORDS = new Set([
  "break",
  "case",
  "chan",
  "const",
  "continue",
  "default",
  "defer",
  "else",
  "false",
  "for",
  "func",
  "go",
  "if",
  "import",
  "interface",
  "map",
  "nil",
  "package",
  "range",
  "return",
  "select",
  "struct",
  "switch",
  "true",
  "type",
  "var",
]);

export type DiffLanguage = "js" | "rs" | "py" | "go" | "css" | "json" | "hash" | "plain";

export function detectLanguage(path: string): DiffLanguage {
  const lower = path.toLowerCase();
  if (/\.(ts|tsx|js|jsx|mjs|cjs)$/.test(lower)) return "js";
  if (lower.endsWith(".rs")) return "rs";
  if (lower.endsWith(".py")) return "py";
  if (lower.endsWith(".go")) return "go";
  if (/\.(css|scss)$/.test(lower)) return "css";
  if (lower.endsWith(".json")) return "json";
  if (/\.(toml|yaml|yml|sh|bash|ps1|gitignore)$/.test(lower)) return "hash";
  return "plain";
}

function keywordSet(lang: DiffLanguage): Set<string> | null {
  switch (lang) {
    case "js":
      return JS_KEYWORDS;
    case "rs":
      return RS_KEYWORDS;
    case "py":
      return PY_KEYWORDS;
    case "go":
      return GO_KEYWORDS;
    case "json":
      return new Set(["true", "false", "null"]);
    default:
      return null;
  }
}

export function tokenizeLine(line: string, lang: DiffLanguage): TokenSegment[] {
  if (lang === "plain" || line.length === 0 || line.length > 500) {
    return [{ text: line, type: "plain" }];
  }

  const keywords = keywordSet(lang);
  const slashComment = lang === "js" || lang === "rs" || lang === "go" || lang === "css";
  const hashComment = lang === "py" || lang === "hash";
  const tokens: TokenSegment[] = [];

  let i = 0;
  let plainStart = 0;

  const flushPlain = (end: number) => {
    if (end > plainStart) {
      tokens.push({ text: line.slice(plainStart, end), type: "plain" });
    }
  };

  while (i < line.length) {
    const ch = line[i];
    const next = line[i + 1];

    // Line comments
    if (slashComment && ch === "/" && next === "/") {
      flushPlain(i);
      tokens.push({ text: line.slice(i), type: "comment" });
      return tokens;
    }
    if (hashComment && ch === "#") {
      flushPlain(i);
      tokens.push({ text: line.slice(i), type: "comment" });
      return tokens;
    }

    // String literals
    if (ch === '"' || ch === "'" || (ch === "`" && lang === "js")) {
      const quote = ch;
      let j = i + 1;
      while (j < line.length) {
        if (line[j] === "\\") {
          j += 2;
          continue;
        }
        if (line[j] === quote) {
          j += 1;
          break;
        }
        j += 1;
      }
      flushPlain(i);
      tokens.push({ text: line.slice(i, j), type: "string" });
      i = j;
      plainStart = j;
      continue;
    }

    // Numbers
    if (ch >= "0" && ch <= "9" && (i === 0 || !/[A-Za-z0-9_]/.test(line[i - 1]))) {
      let j = i + 1;
      while (j < line.length && /[0-9a-fA-FxXbB_.]/.test(line[j])) j += 1;
      flushPlain(i);
      tokens.push({ text: line.slice(i, j), type: "number" });
      i = j;
      plainStart = j;
      continue;
    }

    // Identifiers / keywords / PascalCase types
    if (/[A-Za-z_]/.test(ch)) {
      let j = i + 1;
      while (j < line.length && /[A-Za-z0-9_]/.test(line[j])) j += 1;
      const word = line.slice(i, j);
      if (keywords?.has(word)) {
        flushPlain(i);
        tokens.push({ text: word, type: "keyword" });
        plainStart = j;
      } else if (
        (lang === "js" || lang === "rs" || lang === "go") &&
        word.length > 1 &&
        word[0] >= "A" &&
        word[0] <= "Z" &&
        /[a-z]/.test(word)
      ) {
        flushPlain(i);
        tokens.push({ text: word, type: "type" });
        plainStart = j;
      }
      i = j;
      continue;
    }

    i += 1;
  }

  flushPlain(line.length);
  return tokens;
}

export const TOKEN_CLASS: Record<TokenType, string> = {
  plain: "",
  keyword: "text-[var(--color-processing)]",
  string: "text-[var(--color-success)]",
  comment: "text-[var(--color-tertiary)] italic",
  number: "text-[var(--color-warning)]",
  type: "text-[var(--color-info)]",
};
