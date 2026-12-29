# GitOutbox Testing Strategy

GitOutbox verifies behavior across distinct layers. A passing browser build never proves Tauri IPC, Git execution, tray lifecycle, or Windows scaling.

---

## 1. Active Test Layers

| Layer | Runner / Location | Scope |
|---|---|---|
| **Rust Core Unit & Integration** | `cargo test -p gitoutbox-core --no-fail-fast` (`crates/gitoutbox-core/`) | Pure-`std` `porcelain=v2 -z` parsing, path checks, literal pathspecs, fingerprints, scheduler math, templates, credential sanitization, unsafe-op markers. |
| **Rust Backend & Disposable Repo Integration** | `cargo test -p gitoutbox --no-fail-fast` (`src-tauri/src/`, `src-tauri/tests/phase{2,4,5}_integration.rs`) | SQLite durability, repo locks, exact staging, renames (`--no-renames`), pre-staged protection, crash recovery, deferred `push_at_end`, missed-run policies. |
| **Frontend Legacy Logic / SSR** | `npm run test:legacy` (`tests/{composer,templates,selection}.test.ts` via local `tsx`) | Template expansion parity, repo selection isolation, `ScheduleComposer` hook-order stability. |
| **Frontend Component & Behavior** | `npm run test:vitest` (`tests/**/*.spec.{ts,tsx}` via Vitest + React Testing Library + jsdom) | Changes filters, Drafts bulk eligibility & confirmation, Activity event mapping, error states, IPC mocks (`tests/helpers/`). |

Use `npm test` to run **both** the legacy `tsx` suite and the Vitest component suite.

## 2. Planned Future Layers
- **Native Desktop E2E (`@wdio/tauri-service`, Windows):** Tray menu, close/minimize to tray, quit warning, notifications, Explorer launch, WebView2 CSP.
- **Automated Accessibility (`axe-core`):** Contrast, roles, focus traps, keyboard navigation.
- **Visual Regression & Scaling:** Windows 100%, 125%, 150%, 200% checks.
- **Performance Benchmarks:** Cold launch, idle tray CPU/RAM, large (10,000-file / 10,000-item) fixtures on named reference hardware.
- **Upgrade & Recovery Matrix:** Upgrading copied `v0.2.2` databases (`R10`), simulated migration failures, sleep/wake/DST transitions, multi-instance contention.

## 3. Fixtures & Isolation
- Integration tests must use disposable `std::env::temp_dir()` repositories, local bare remotes, and temporary/in-memory SQLite databases.
- `tools/demo-data/` is for isolated manual QA and screenshot seeding only — always pass `--db <temp.db>` so real `%APPDATA%` databases are never modified.
- Never disable or weaken existing assertions to make a suite green.
