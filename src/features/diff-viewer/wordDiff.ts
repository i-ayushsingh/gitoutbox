/**
 * Bounded word-level diff helper for paired remove/add lines in unified/split diffs.
 * Pure TypeScript, zero dependencies. Skips very long lines to stay responsive.
 */

export interface WordSegment {
  text: string;
  changed: boolean;
}

const MAX_INLINE_CHARS = 320;

export function computeWordDiff(
  oldLine: string,
  newLine: string,
): { oldSegments: WordSegment[]; newSegments: WordSegment[] } {
  if (
    oldLine === newLine ||
    oldLine.length > MAX_INLINE_CHARS ||
    newLine.length > MAX_INLINE_CHARS
  ) {
    return {
      oldSegments: [{ text: oldLine, changed: false }],
      newSegments: [{ text: newLine, changed: false }],
    };
  }

  // Fast common prefix / suffix trim — handles most edits in O(n).
  let prefix = 0;
  const minLen = Math.min(oldLine.length, newLine.length);
  while (prefix < minLen && oldLine[prefix] === newLine[prefix]) {
    prefix += 1;
  }

  let suffix = 0;
  while (
    suffix < minLen - prefix &&
    oldLine[oldLine.length - 1 - suffix] === newLine[newLine.length - 1 - suffix]
  ) {
    suffix += 1;
  }

  const oldPrefix = oldLine.slice(0, prefix);
  const oldMid = oldLine.slice(prefix, oldLine.length - suffix);
  const oldSuffix = oldLine.slice(oldLine.length - suffix);

  const newPrefix = newLine.slice(0, prefix);
  const newMid = newLine.slice(prefix, newLine.length - suffix);
  const newSuffix = newLine.slice(newLine.length - suffix);

  const build = (p: string, m: string, s: string): WordSegment[] => {
    const out: WordSegment[] = [];
    if (p) out.push({ text: p, changed: false });
    if (m) out.push({ text: m, changed: true });
    if (s) out.push({ text: s, changed: false });
    return out.length > 0 ? out : [{ text: "", changed: false }];
  };

  return {
    oldSegments: build(oldPrefix, oldMid, oldSuffix),
    newSegments: build(newPrefix, newMid, newSuffix),
  };
}
