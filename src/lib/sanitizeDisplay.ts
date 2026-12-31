/**
 * Strips misleading bidirectional override/isolate characters and ANSI escape
 * sequences for safe display of repository-controlled text (filenames, branches,
 * commit messages) without altering stored Git identifiers.
 */

// biome-ignore lint/suspicious/noControlCharactersInRegex: intentional stripping of ANSI/control characters for display safety
const ANSI_ESCAPE_RE = /\x1B(?:[@-Z\\-_]|\[[0-?]*[ -/]*[@-~])/g;
const BIDI_CONTROL_RE = /[\u202A-\u202E\u2066-\u2069\u200E\u200F\u061C]/g;

export function sanitizeDisplayText(input: string): string {
  if (!input) return input;
  return input.replace(ANSI_ESCAPE_RE, "").replace(BIDI_CONTROL_RE, "");
}
