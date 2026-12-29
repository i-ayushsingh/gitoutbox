---
name: gitoutbox-rust
description: >-
  Rust, Tokio, Tauri command, locking, subprocess, and Clippy conventions for
  GitOutbox (`crates/gitoutbox-core` and `src-tauri`).
---

# GitOutbox Rust

## Activation Criteria
Activate when editing `.rs` files, `Cargo.toml`, Tauri commands, background scheduler loops, or resolving Clippy/rustfmt issues.

## Relevant Locations
- `crates/gitoutbox-core/src/` — pure `std`, zero external deps
- `src-tauri/src/commands.rs` — async Tauri IPC wrappers
- `src-tauri/src/lib.rs` — `ExecutionLocks`, `tick_scheduler`, tray, `CLOSE_TO_TRAY`/`MINIMIZE_TO_TRAY` atomics
- `src-tauri/src/execution.rs` — shared execution orchestration
- `rustfmt.toml`, `Cargo.toml`

## Required Prior Knowledge
- Active Windows toolchain: `stable-x86_64-pc-windows-msvc` (via directory override; VS 2022 Build Tools + Windows SDK `10.0.26100.0`).
- `ExecutionLocks` is always acquired outside `Db.0`; `Db.0` never acquires `ExecutionLocks`.

## Procedure
1. Keep `gitoutbox-core` free of external crates; use `std::process::Command`, `std::thread`, and `std::time` directly.
2. Wrap blocking SQLite/Git/filesystem work inside `async` Tauri commands and the Tokio scheduler loop using `tauri::async_runtime::spawn_blocking`.
3. Use `Db::conn()?` (never `.lock().unwrap()`) in new/edited DB code.
4. Use `#[tauri::command(rename_all = "snake_case")]` on every multi-word command parameter.
5. Call `locks.remove_lock(id)` when removing a repository.
6. Route every Git invocation through `gitoutbox_core::git` helpers so timeouts, env guards, and sanitization apply uniformly.
7. Validate command inputs (`limit` bounds, registered directory checks in `open_in_explorer`, repo identity in `capture_fingerprints`).

## Constraints
- Never bypass `git::run_git_with_options` with raw `Command::new("git")` in `executor.rs` or `src-tauri`.
- Never swallow critical persistence or rollback errors with `let _ =`.
- Never slice commit hashes without `.get(..7).unwrap_or(...)`.

## Verification Commands
- `cargo fmt --all -- --check`
- `cargo clippy --workspace --all-targets --no-deps`
- `cargo test --workspace --no-fail-fast`

## Common Mistakes
- Blocking Tokio worker threads with synchronous `Command::output()` or SQLite queries.
- Locking SQLite inside `WindowEvent::Resized` instead of reading `AtomicBool` caches.
- Returning raw `String` errors that drop `CommitFailure` certainty info.

## Completion Checklist
- [ ] `cargo fmt --all -- --check` passes
- [ ] No new Clippy warnings introduced
- [ ] Targeted tests pass
- [ ] No new dependencies in `gitoutbox-core`
