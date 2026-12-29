# Phase 0.5 Stabilization Progress

**Branch:** `next` (from `main` @ `bf326fc`)  
**Version:** `0.2.2` (unchanged)  
**Policy:** Single agent, sequential subphases, no commits/pushes, zero-dep `gitoutbox-core` preserved.

| Subphase | Status | Output Doc |
|---|---|---|
| 0.5A — Environment & Baseline | **COMPLETE** | [00-baseline.md](00-baseline.md) |
| 0.5B — Regression Verification & npm Audit | **COMPLETE** | [01-regression-verification.md](01-regression-verification.md), [02-dependency-security-triage.md](02-dependency-security-triage.md) |
| 0.5C — Rename & Exact Path Correctness | **COMPLETE** | [03-path-and-rename-fixes.md](03-path-and-rename-fixes.md) |
| 0.5D — Recovery & Index Preservation | **COMPLETE** | [04-recovery-and-index-fixes.md](04-recovery-and-index-fixes.md) |
| 0.5E — Git Subprocess Reliability | **COMPLETE** | [05-subprocess-reliability.md](05-subprocess-reliability.md) |
| 0.5F — Async Runtime & Database Stability | **COMPLETE** | [06-runtime-and-database.md](06-runtime-and-database.md) |
| 0.5G — Functional & Security Fixes | **COMPLETE** | [07-functional-and-security-fixes.md](07-functional-and-security-fixes.md) |
| 0.5H — Complete Verification & Formatting | **COMPLETE** | [08-final-verification.md](08-final-verification.md) |

## Final Snapshot (`test-verified`)
- `npm run build`: PASS (`811 ms`, `vite v8.3.7`, 0 warnings)
- `npm test`: PASS (3/3 suites, local `tsx@4.23.16`)
- `npm audit --json` & `--omit=dev`: 0 vulnerabilities
- `cargo fmt --all -- --check`: PASS (`FMT_CHECK_EXIT=0`)
- `cargo clippy --workspace --all-targets --no-deps`: PASS (`CLIPPY_EXIT=0`, 0 in `gitoutbox-core`, 5 in `src-tauri/src/lib.rs`)
- `cargo test --workspace --no-fail-fast`: **190/190 PASS** (+7 new regression tests)
- Runtime verification: not executed (documented honestly in `08-final-verification.md`)
