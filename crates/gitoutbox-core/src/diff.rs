//! Read-only Git diff inspection (Phase 4E.3).
//!
//! Pure-std, zero-dependency module that validates repository-relative paths,
//! blocks symlink/junction escapes, disables external diff helpers/textconv,
//! enforces bounded file/output/line/time limits, and parses unified diffs
//! into structured hunks safe for rendering as untrusted plain text.

use std::fs::{self, File};
use std::io::Read;
use std::path::Path;
use std::time::Duration;

use crate::change::{Change, ChangeType};
use crate::executor::validate_assigned_path;
use crate::git::{self, run_git_readonly_bounded};

/// Maximum untracked file size read into memory (1 MiB).
pub const MAX_PREVIEW_FILE_BYTES: u64 = 1024 * 1024;
/// Maximum raw unified diff stdout captured from Git (2 MiB).
pub const MAX_DIFF_OUTPUT_BYTES: usize = 2 * 1024 * 1024;
/// Maximum structured diff lines returned to the frontend.
pub const MAX_DIFF_LINES: usize = 4000;
/// Timeout for a single read-only diff invocation.
pub const DIFF_TIMEOUT: Duration = Duration::from_secs(15);
/// Number of initial bytes inspected for NUL bytes (binary detection).
const BINARY_SNIFF_BYTES: usize = 8192;

/// Comparison baseline for a diff preview.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DiffSource {
    /// Working tree vs index (or HEAD when unstaged-only / unborn).
    WorktreeVsIndex,
    /// Index vs HEAD (or empty tree on unborn repo).
    IndexVsHead,
    /// Working tree vs HEAD (or empty tree on unborn repo).
    WorktreeVsHead,
    /// New untracked file vs empty.
    UntrackedNew,
    /// Deleted file vs HEAD/index.
    Deleted,
}

impl DiffSource {
    pub fn as_str(self) -> &'static str {
        match self {
            DiffSource::WorktreeVsIndex => "worktree_vs_index",
            DiffSource::IndexVsHead => "index_vs_head",
            DiffSource::WorktreeVsHead => "worktree_vs_head",
            DiffSource::UntrackedNew => "untracked_new",
            DiffSource::Deleted => "deleted",
        }
    }

    pub fn from_option(raw: Option<&str>) -> Option<Self> {
        match raw {
            Some("worktree_vs_index") => Some(DiffSource::WorktreeVsIndex),
            Some("index_vs_head") => Some(DiffSource::IndexVsHead),
            Some("worktree_vs_head") => Some(DiffSource::WorktreeVsHead),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DiffLineKind {
    Context,
    Add,
    Remove,
}

impl DiffLineKind {
    pub fn as_str(self) -> &'static str {
        match self {
            DiffLineKind::Context => "context",
            DiffLineKind::Add => "add",
            DiffLineKind::Remove => "remove",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DiffLine {
    pub kind: DiffLineKind,
    pub old_line: Option<u32>,
    pub new_line: Option<u32>,
    pub content: String,
    pub no_newline: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DiffHunk {
    pub header: String,
    pub old_start: u32,
    pub old_lines: u32,
    pub new_start: u32,
    pub new_lines: u32,
    pub lines: Vec<DiffLine>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DiffStatus {
    Ok,
    Binary,
    Oversized,
    Unsupported,
    Missing,
    Error,
}

impl DiffStatus {
    pub fn as_str(self) -> &'static str {
        match self {
            DiffStatus::Ok => "ok",
            DiffStatus::Binary => "binary",
            DiffStatus::Oversized => "oversized",
            DiffStatus::Unsupported => "unsupported",
            DiffStatus::Missing => "missing",
            DiffStatus::Error => "error",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FileDiff {
    pub status: DiffStatus,
    pub path: String,
    pub original_path: Option<String>,
    pub change_type: Option<ChangeType>,
    pub comparison_source: String,
    pub staged: bool,
    pub additions: usize,
    pub deletions: usize,
    pub truncated: bool,
    pub is_empty_file: bool,
    pub line_ending: String,
    pub message: Option<String>,
    pub hunks: Vec<DiffHunk>,
}

impl FileDiff {
    fn non_ok(
        status: DiffStatus,
        path: String,
        original_path: Option<String>,
        change_type: Option<ChangeType>,
        comparison_source: &str,
        staged: bool,
        message: impl Into<String>,
    ) -> Self {
        Self {
            status,
            path,
            original_path,
            change_type,
            comparison_source: comparison_source.to_string(),
            staged,
            additions: 0,
            deletions: 0,
            truncated: false,
            is_empty_file: false,
            line_ending: "none".to_string(),
            message: Some(message.into()),
            hunks: Vec::new(),
        }
    }
}

/// Check that neither the target nor any intermediate component under `repo_root`
/// is a symlink or reparse point (junction on Windows).
fn reject_symlink_or_junction(repo_root: &Path, rel_path: &str) -> Result<(), String> {
    let mut current = repo_root.to_path_buf();
    for part in rel_path.split('/') {
        if part.is_empty() || part == "." {
            continue;
        }
        current.push(part);
        match fs::symlink_metadata(&current) {
            Ok(meta) => {
                if meta.file_type().is_symlink() {
                    return Err(format!("Symlink path blocked for diff preview: {rel_path}"));
                }
                #[cfg(windows)]
                {
                    use std::os::windows::fs::MetadataExt;
                    const FILE_ATTRIBUTE_REPARSE_POINT: u32 = 0x0400;
                    if (meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT) != 0 {
                        return Err(format!(
                            "Reparse point or junction blocked for diff preview: {rel_path}"
                        ));
                    }
                }
            }
            // Deleted file or directory that no longer exists is handled safely downstream.
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(()),
            Err(e) => return Err(format!("Cannot inspect path metadata: {e}")),
        }
    }
    Ok(())
}

/// Return true if HEAD resolves to a commit (false on unborn repositories).
fn has_head_commit(repo_root: &Path) -> bool {
    run_git_readonly_bounded(
        repo_root,
        &["rev-parse", "--verify", "--quiet", "HEAD"],
        Duration::from_secs(5),
        1024,
    )
    .map(|o| o.success)
    .unwrap_or(false)
}

/// Detect line ending style strictly from unified-diff content lines (`+`, `-`, ` `),
/// ignoring LF-terminated Git diff header lines (`@@`, `---`, `+++`, `diff --git`).
fn detect_diff_content_line_ending(raw_diff: &str) -> &'static str {
    let mut has_crlf = false;
    let mut has_lf = false;
    let mut in_hunk = false;
    for raw_line in raw_diff.split('\n') {
        if raw_line.starts_with("@@ ") {
            in_hunk = true;
            continue;
        }
        if !in_hunk {
            continue;
        }
        if raw_line.starts_with('+') || raw_line.starts_with('-') || raw_line.starts_with(' ') {
            if raw_line.ends_with('\r') {
                has_crlf = true;
            } else {
                has_lf = true;
            }
            if has_crlf && has_lf {
                return "mixed";
            }
        }
    }
    match (has_crlf, has_lf) {
        (true, false) => "crlf",
        (false, true) => "lf",
        (true, true) => "mixed",
        (false, false) => "none",
    }
}

/// Detect line ending style from raw text lines.
fn detect_line_ending(bytes: &[u8]) -> &'static str {
    let mut has_crlf = false;
    let mut has_lf = false;
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'\n' {
            if i > 0 && bytes[i - 1] == b'\r' {
                has_crlf = true;
            } else {
                has_lf = true;
            }
            if has_crlf && has_lf {
                return "mixed";
            }
        }
        i += 1;
    }
    match (has_crlf, has_lf) {
        (true, false) => "crlf",
        (false, true) => "lf",
        (true, true) => "mixed",
        (false, false) => "none",
    }
}

/// Inspect a read-only diff for a single changed path in `repo_root`.
///
/// The path is validated lexically, checked against symlink/junction escapes,
/// and matched against the live `git status --porcelain=v2 -z` output so
/// arbitrary files outside the repo or outside current changes cannot be read.
pub fn inspect_file_diff(
    repo_root: &Path,
    path: &str,
    requested_source: Option<DiffSource>,
) -> FileDiff {
    // 1. Validate repo exists and path is safe repo-relative.
    if !repo_root.is_dir() {
        return FileDiff::non_ok(
            DiffStatus::Error,
            path.to_string(),
            None,
            None,
            "unknown",
            false,
            "Repository directory no longer exists or is inaccessible.",
        );
    }

    let resolved = match validate_assigned_path(repo_root, path) {
        Ok(p) => p,
        Err(reason) => {
            return FileDiff::non_ok(
                DiffStatus::Unsupported,
                path.to_string(),
                None,
                None,
                "rejected",
                false,
                reason,
            );
        }
    };

    if let Err(reason) = reject_symlink_or_junction(repo_root, path) {
        return FileDiff::non_ok(
            DiffStatus::Unsupported,
            path.to_string(),
            None,
            None,
            "rejected",
            false,
            reason,
        );
    }

    // 2. Match against live repository status so stale/unrelated paths fail cleanly.
    let status_entries = match git::get_status(repo_root) {
        Ok(s) => s,
        Err(e) => {
            return FileDiff::non_ok(
                DiffStatus::Error,
                path.to_string(),
                None,
                None,
                "unknown",
                false,
                format!("Failed to inspect repository status: {e}"),
            );
        }
    };

    let Some(entry) = status_entries.iter().find(|c| c.path == path) else {
        return FileDiff::non_ok(
            DiffStatus::Missing,
            path.to_string(),
            None,
            None,
            "none",
            false,
            "This file no longer appears in the repository's changed files. Refresh to sync.",
        );
    };

    if let Some(ref orig) = entry.original_path {
        if let Err(reason) = validate_assigned_path(repo_root, orig) {
            return FileDiff::non_ok(
                DiffStatus::Unsupported,
                path.to_string(),
                Some(orig.clone()),
                Some(entry.change_type),
                "rejected",
                entry.staged,
                reason,
            );
        }
        if let Err(reason) = reject_symlink_or_junction(repo_root, orig) {
            return FileDiff::non_ok(
                DiffStatus::Unsupported,
                path.to_string(),
                Some(orig.clone()),
                Some(entry.change_type),
                "rejected",
                entry.staged,
                reason,
            );
        }
    }

    // 3. Dispatch according to change type.
    match entry.change_type {
        ChangeType::Untracked => preview_untracked(&resolved, entry),
        ChangeType::Modified | ChangeType::Deleted | ChangeType::Renamed => {
            preview_tracked(repo_root, entry, requested_source)
        }
    }
}

fn preview_untracked(resolved: &Path, entry: &Change) -> FileDiff {
    let meta = match fs::symlink_metadata(resolved) {
        Ok(m) => m,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
            return FileDiff::non_ok(
                DiffStatus::Missing,
                entry.path.clone(),
                None,
                Some(ChangeType::Untracked),
                DiffSource::UntrackedNew.as_str(),
                false,
                "Untracked file was removed or renamed before preview completed.",
            );
        }
        Err(e) => {
            return FileDiff::non_ok(
                DiffStatus::Error,
                entry.path.clone(),
                None,
                Some(ChangeType::Untracked),
                DiffSource::UntrackedNew.as_str(),
                false,
                format!("Could not read file metadata: {e}"),
            );
        }
    };

    if !meta.is_file() {
        return FileDiff::non_ok(
            DiffStatus::Unsupported,
            entry.path.clone(),
            None,
            Some(ChangeType::Untracked),
            DiffSource::UntrackedNew.as_str(),
            false,
            "Preview is only available for regular files.",
        );
    }

    if meta.len() > MAX_PREVIEW_FILE_BYTES {
        return FileDiff::non_ok(
            DiffStatus::Oversized,
            entry.path.clone(),
            None,
            Some(ChangeType::Untracked),
            DiffSource::UntrackedNew.as_str(),
            false,
            format!(
                "File is {:.1} MiB, exceeding the 1.0 MiB preview limit.",
                meta.len() as f64 / (1024.0 * 1024.0)
            ),
        );
    }

    let mut file = match File::open(resolved) {
        Ok(f) => f,
        Err(e) => {
            return FileDiff::non_ok(
                DiffStatus::Error,
                entry.path.clone(),
                None,
                Some(ChangeType::Untracked),
                DiffSource::UntrackedNew.as_str(),
                false,
                format!("Could not open file for preview: {e}"),
            );
        }
    };

    // Read up to MAX_PREVIEW_FILE_BYTES + 1 to defend against file growth during read.
    let mut bytes = Vec::with_capacity(meta.len().min(MAX_PREVIEW_FILE_BYTES) as usize);
    if let Err(e) = file
        .by_ref()
        .take(MAX_PREVIEW_FILE_BYTES + 1)
        .read_to_end(&mut bytes)
    {
        return FileDiff::non_ok(
            DiffStatus::Error,
            entry.path.clone(),
            None,
            Some(ChangeType::Untracked),
            DiffSource::UntrackedNew.as_str(),
            false,
            format!("Failed while reading file: {e}"),
        );
    }

    if bytes.len() as u64 > MAX_PREVIEW_FILE_BYTES {
        return FileDiff::non_ok(
            DiffStatus::Oversized,
            entry.path.clone(),
            None,
            Some(ChangeType::Untracked),
            DiffSource::UntrackedNew.as_str(),
            false,
            "File grew beyond the 1.0 MiB preview limit during inspection.",
        );
    }

    if bytes.is_empty() {
        return FileDiff {
            status: DiffStatus::Ok,
            path: entry.path.clone(),
            original_path: None,
            change_type: Some(ChangeType::Untracked),
            comparison_source: DiffSource::UntrackedNew.as_str().to_string(),
            staged: false,
            additions: 0,
            deletions: 0,
            truncated: false,
            is_empty_file: true,
            line_ending: "none".to_string(),
            message: Some("New empty file (0 bytes).".to_string()),
            hunks: Vec::new(),
        };
    }

    let sniff_len = bytes.len().min(BINARY_SNIFF_BYTES);
    if bytes[..sniff_len].contains(&0) {
        return FileDiff::non_ok(
            DiffStatus::Binary,
            entry.path.clone(),
            None,
            Some(ChangeType::Untracked),
            DiffSource::UntrackedNew.as_str(),
            false,
            "Binary file preview is not supported.",
        );
    }

    let text = match String::from_utf8(bytes) {
        Ok(t) => t,
        Err(_) => {
            return FileDiff::non_ok(
                DiffStatus::Unsupported,
                entry.path.clone(),
                None,
                Some(ChangeType::Untracked),
                DiffSource::UntrackedNew.as_str(),
                false,
                "Non-UTF-8 text encoding cannot be previewed safely.",
            );
        }
    };

    let line_ending = detect_line_ending(text.as_bytes()).to_string();
    let ends_with_newline = text.ends_with('\n');
    let raw_lines: Vec<&str> = text.split('\n').collect();
    let total_lines = if ends_with_newline && raw_lines.last() == Some(&"") {
        raw_lines.len() - 1
    } else {
        raw_lines.len()
    };

    let truncated = total_lines > MAX_DIFF_LINES;
    let take_count = total_lines.min(MAX_DIFF_LINES);
    let mut lines = Vec::with_capacity(take_count);

    for (idx, line) in raw_lines.iter().take(take_count).enumerate() {
        let cleaned = line.strip_suffix('\r').unwrap_or(line);
        let is_last_without_nl = !ends_with_newline && idx + 1 == total_lines;
        lines.push(DiffLine {
            kind: DiffLineKind::Add,
            old_line: None,
            new_line: Some((idx + 1) as u32),
            content: cleaned.to_string(),
            no_newline: is_last_without_nl,
        });
    }

    let header = format!("@@ -0,0 +1,{take_count} @@");
    FileDiff {
        status: DiffStatus::Ok,
        path: entry.path.clone(),
        original_path: None,
        change_type: Some(ChangeType::Untracked),
        comparison_source: DiffSource::UntrackedNew.as_str().to_string(),
        staged: false,
        additions: total_lines,
        deletions: 0,
        truncated,
        is_empty_file: false,
        line_ending,
        message: if truncated {
            Some(format!(
                "Showing first {MAX_DIFF_LINES} of {total_lines} lines."
            ))
        } else {
            None
        },
        hunks: vec![DiffHunk {
            header,
            old_start: 0,
            old_lines: 0,
            new_start: 1,
            new_lines: take_count as u32,
            lines,
        }],
    }
}

fn preview_tracked(
    repo_root: &Path,
    entry: &Change,
    requested_source: Option<DiffSource>,
) -> FileDiff {
    let has_head = has_head_commit(repo_root);
    let effective_source = match requested_source {
        Some(DiffSource::IndexVsHead) => DiffSource::IndexVsHead,
        Some(DiffSource::WorktreeVsHead) if has_head => DiffSource::WorktreeVsHead,
        Some(DiffSource::WorktreeVsIndex) => DiffSource::WorktreeVsIndex,
        _ => {
            if entry.staged && !has_head {
                DiffSource::IndexVsHead
            } else if entry.staged {
                // Default to showing the full change vs HEAD when staged, unless explicitly asked.
                DiffSource::WorktreeVsHead
            } else {
                DiffSource::WorktreeVsIndex
            }
        }
    };

    let mut args: Vec<&str> = vec![
        "--literal-pathspecs",
        "diff",
        "--no-ext-diff",
        "--no-textconv",
        "--no-color",
        "--unified=3",
        "--src-prefix=a/",
        "--dst-prefix=b/",
    ];

    match effective_source {
        DiffSource::IndexVsHead => {
            args.push("--cached");
            if entry.change_type == ChangeType::Renamed {
                args.push("-M");
            } else {
                args.push("--no-renames");
            }
        }
        DiffSource::WorktreeVsHead if has_head => {
            if entry.change_type == ChangeType::Renamed {
                args.push("-M");
            } else {
                args.push("--no-renames");
            }
            args.push("HEAD");
        }
        _ => {
            if entry.change_type == ChangeType::Renamed {
                args.push("-M");
            } else {
                args.push("--no-renames");
            }
        }
    }

    args.push("--");
    if let Some(ref orig) = entry.original_path {
        args.push(orig.as_str());
    }
    args.push(entry.path.as_str());

    let out = match run_git_readonly_bounded(repo_root, &args, DIFF_TIMEOUT, MAX_DIFF_OUTPUT_BYTES)
    {
        Ok(o) => o,
        Err(e) => {
            return FileDiff::non_ok(
                DiffStatus::Error,
                entry.path.clone(),
                entry.original_path.clone(),
                Some(entry.change_type),
                effective_source.as_str(),
                entry.staged,
                format!("Git diff failed: {e}"),
            );
        }
    };

    if !out.success {
        return FileDiff::non_ok(
            DiffStatus::Error,
            entry.path.clone(),
            entry.original_path.clone(),
            Some(entry.change_type),
            effective_source.as_str(),
            entry.staged,
            if out.stderr.is_empty() {
                "Git diff returned an unexpected error.".to_string()
            } else {
                out.stderr
            },
        );
    }

    if out.stdout_truncated {
        return FileDiff::non_ok(
            DiffStatus::Oversized,
            entry.path.clone(),
            entry.original_path.clone(),
            Some(entry.change_type),
            effective_source.as_str(),
            entry.staged,
            "Diff output exceeded the 2.0 MiB preview limit.",
        );
    }

    // If diff is empty against the chosen baseline (e.g., staged-only vs worktree),
    // try comparing index vs HEAD when caller didn't explicitly lock the source.
    if out.stdout.is_empty() && requested_source.is_none() && entry.staged {
        return preview_tracked(repo_root, entry, Some(DiffSource::IndexVsHead));
    }

    let raw_text = match String::from_utf8(out.stdout) {
        Ok(t) => t,
        Err(_) => {
            return FileDiff::non_ok(
                DiffStatus::Unsupported,
                entry.path.clone(),
                entry.original_path.clone(),
                Some(entry.change_type),
                effective_source.as_str(),
                entry.staged,
                "Diff contains non-UTF-8 bytes and cannot be previewed safely.",
            );
        }
    };

    if raw_text.contains("\nBinary files ") || raw_text.starts_with("Binary files ") {
        return FileDiff::non_ok(
            DiffStatus::Binary,
            entry.path.clone(),
            entry.original_path.clone(),
            Some(entry.change_type),
            effective_source.as_str(),
            entry.staged,
            "Binary file preview is not supported.",
        );
    }

    if raw_text.trim().is_empty() {
        return FileDiff {
            status: DiffStatus::Ok,
            path: entry.path.clone(),
            original_path: entry.original_path.clone(),
            change_type: Some(entry.change_type),
            comparison_source: effective_source.as_str().to_string(),
            staged: entry.staged,
            additions: 0,
            deletions: 0,
            truncated: false,
            is_empty_file: true,
            line_ending: "none".to_string(),
            message: Some("No textual differences for the selected comparison.".to_string()),
            hunks: Vec::new(),
        };
    }

    let line_ending = detect_diff_content_line_ending(&raw_text).to_string();
    let (hunks, additions, deletions, truncated) = parse_unified_diff(&raw_text, MAX_DIFF_LINES);

    FileDiff {
        status: DiffStatus::Ok,
        path: entry.path.clone(),
        original_path: entry.original_path.clone(),
        change_type: Some(entry.change_type),
        comparison_source: effective_source.as_str().to_string(),
        staged: entry.staged,
        additions,
        deletions,
        truncated,
        is_empty_file: false,
        line_ending,
        message: if truncated {
            Some(format!("Diff truncated at {MAX_DIFF_LINES} lines."))
        } else {
            None
        },
        hunks,
    }
}

/// Parse standard unified diff text into structured hunks.
pub fn parse_unified_diff(raw: &str, max_lines: usize) -> (Vec<DiffHunk>, usize, usize, bool) {
    let mut hunks: Vec<DiffHunk> = Vec::new();
    let mut current: Option<DiffHunk> = None;
    let mut old_line: u32 = 0;
    let mut new_line: u32 = 0;
    let mut additions = 0usize;
    let mut deletions = 0usize;
    let mut total_emitted = 0usize;
    let mut truncated = false;

    for raw_line in raw.split('\n') {
        let line = raw_line.strip_suffix('\r').unwrap_or(raw_line);

        if line.starts_with("@@ ") {
            if let Some(h) = current.take() {
                hunks.push(h);
            }
            if let Some((os, ol, ns, nl)) = parse_hunk_header(line) {
                old_line = os;
                new_line = ns;
                current = Some(DiffHunk {
                    header: line.to_string(),
                    old_start: os,
                    old_lines: ol,
                    new_start: ns,
                    new_lines: nl,
                    lines: Vec::new(),
                });
            }
            continue;
        }

        let Some(ref mut hunk) = current else {
            continue;
        };

        if line.starts_with("\\ No newline at end of file") {
            if let Some(last) = hunk.lines.last_mut() {
                last.no_newline = true;
            }
            continue;
        }

        if total_emitted >= max_lines {
            truncated = true;
            break;
        }

        if let Some(rest) = line.strip_prefix('+') {
            additions += 1;
            total_emitted += 1;
            hunk.lines.push(DiffLine {
                kind: DiffLineKind::Add,
                old_line: None,
                new_line: Some(new_line),
                content: rest.to_string(),
                no_newline: false,
            });
            new_line += 1;
        } else if let Some(rest) = line.strip_prefix('-') {
            deletions += 1;
            total_emitted += 1;
            hunk.lines.push(DiffLine {
                kind: DiffLineKind::Remove,
                old_line: Some(old_line),
                new_line: None,
                content: rest.to_string(),
                no_newline: false,
            });
            old_line += 1;
        } else if let Some(rest) = line.strip_prefix(' ') {
            total_emitted += 1;
            hunk.lines.push(DiffLine {
                kind: DiffLineKind::Context,
                old_line: Some(old_line),
                new_line: Some(new_line),
                content: rest.to_string(),
                no_newline: false,
            });
            old_line += 1;
            new_line += 1;
        }
    }

    if let Some(h) = current.take() {
        hunks.push(h);
    }

    (hunks, additions, deletions, truncated)
}

fn parse_hunk_header(header: &str) -> Option<(u32, u32, u32, u32)> {
    let rest = header.strip_prefix("@@ -")?;
    let end = rest.find(" @@")?;
    let range = &rest[..end];
    let (old_part, new_part) = range.split_once(" +")?;
    let (os, ol) = parse_range(old_part)?;
    let (ns, nl) = parse_range(new_part)?;
    Some((os, ol, ns, nl))
}

fn parse_range(part: &str) -> Option<(u32, u32)> {
    match part.split_once(',') {
        Some((s, l)) => Some((s.parse().ok()?, l.parse().ok()?)),
        None => Some((part.parse().ok()?, 1)),
    }
}
