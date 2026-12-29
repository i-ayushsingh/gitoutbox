# Phase 0.5C — Rename and Exact Path Correctness

**Date:** 2026-12-29  
**Branch:** `next` @ `bf326fc`  
**Addressed findings:** `GS-01` (P0), `GS-03` (P0), `GS-13` (P2), plus partial `GS-17` (fail-closed missing fingerprint in `verify_staged_fingerprints`).

---

## Changes Made

1. **`crates/gitoutbox-core/src/executor.rs`**
   - Added `expected_index_paths(files)` returning sorted, deduplicated destination + `original_path` for renamed files.
   - Hardened `validate_assigned_path` to reject NUL bytes, backslashes `\`, `.git/` metadata paths (case-insensitive), and Windows reserved device names (`CON`, `PRN`, `AUX`, `NUL`, `COM1`–`COM9`, `LPT1`–`LPT9`) / trailing dot or space.
   - Updated `git_hash_object` to pass `--` before the path (`git hash-object -- <path>`).
   - Updated `get_staged_hash` to run `git --literal-pathspecs ls-files --stage -z -- <path>`, parse NUL-terminated entries, match exact path, and fail closed on non-`0` conflict stages or duplicates.
   - Updated `stage_assigned_paths` to run `git --literal-pathspecs add -- <paths>`.
   - Updated `get_staged_paths` to pass **`--no-renames`** (`git diff --cached --no-renames --name-only -z`) — discovered via `verify_staged_fingerprints_e2e_renamed` that without `--no-renames`, Git collapses a staged rename to only the destination path!
   - Updated `compute_fingerprint` and `verify_staged_fingerprints` for `"renamed"` to require non-empty `original_path` removed from both worktree and index.
   - Made `verify_staged_fingerprints` fail closed (`MISSING_EXPECTED_FINGERPRINT`) on missing expected entries instead of `continue`.
2. **`src-tauri/src/execution.rs`**
   - Built `assigned_paths` via `executor::expected_index_paths(&details)` consistently across path validation, status check, pre-staged check, staging, and post-stage verification.
   - Reordered `verify_staged_paths` to run **immediately after** `stage_assigned_paths` and **before** `verify_staged_fingerprints`.
3. **`src-tauri/src/db.rs`**
   - Validated `original_path` for renamed entries inside `schedule_items_with_fingerprints`.
4. **`src-tauri/tests/phase4_integration.rs`**
   - Strengthened `verify_staged_fingerprints_e2e_renamed` to assert original path removal, destination content, clean `git status --porcelain`, and both paths present in `git diff-tree -M`.

## Tests Added / Strengthened & Results

- `expected_index_paths_includes_rename_original` (unit)
- `reject_special_and_git_metadata_paths` (unit)
- `literal_pathspecs_do_not_expand_brackets_or_hyphens` (unit)
- `verify_staged_fingerprints_fails_closed_on_missing_expected` (unit)
- `verify_staged_fingerprints_rejects_rename_with_existing_original` (unit)
- `verify_staged_fingerprints_e2e_renamed` (strengthened integration)

**Verification (`test-verified`):**
- `cargo test -p gitoutbox-core --no-fail-fast`: **107/107 PASS** (99 unit + 8 integration)
- `cargo test -p gitoutbox --test phase4_integration verify_staged_fingerprints_e2e_renamed`: **PASS** (1/1 after adding `--no-renames`)
