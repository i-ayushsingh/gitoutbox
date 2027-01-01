## Summary
Briefly describe what changed and why.

## Type of Change
- [ ] Bug fix
- [ ] Enhancement / feature
- [ ] Documentation
- [ ] Performance / accessibility
- [ ] Build / packaging / CI

## Checklist
- [ ] `npm run check` passes (typecheck, lint, format, tests, build)
- [ ] `cargo fmt --all -- --check`, `cargo clippy --workspace --all-targets --no-deps -- -D warnings`, and `cargo test --workspace --no-fail-fast` pass
- [ ] `tools/repo-hygiene-check.ps1` passes (no secrets, DBs, binaries, or personal paths)
- [ ] Git safety invariants preserved (explicit-path staging, no auto-checkout/stash/reset/force-push, fail-closed errors, redacted logs)
- [ ] Documentation updated where behavior changed
- [ ] Screenshots attached for UI changes (using synthetic data only)
- [ ] Changes stay focused on this task
