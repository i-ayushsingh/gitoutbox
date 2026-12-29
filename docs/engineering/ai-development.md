# AI-Assisted Development Guide

GitOutbox is developed with AI coding agents (Antigravity, Codex, OpenCode, and compatible tools). All agents operate under the same architecture, safety, and verification contract — the desktop application itself has **zero** dependency on any agent tool or MCP server.

---

## 1. Instruction Hierarchy & Skills

1. **Direct user instructions**
2. **[AGENTS.md](../../AGENTS.md)** — single cross-agent contract (architecture, 14 Git safety invariants, commands, terminology)
3. **[docs/product/](../product/GitOutbox-PRD.md)** — authoritative PRD, confirmed decisions, and roadmap
4. **Canonical contributor skills** (tracked in Git under `.agents/skills/gitoutbox-*/`):
   - `gitoutbox-architecture` · `gitoutbox-safety` · `gitoutbox-rust`
   - `gitoutbox-frontend` · `gitoutbox-database` · `gitoutbox-testing`
   - `gitoutbox-review` · `gitoutbox-documentation` · `gitoutbox-release`

Keep always-loaded rules concise in `AGENTS.md` and load specialized skills on demand.

## 2. Agent Tool Compatibility
- **Antigravity:** Automatically discovers `AGENTS.md` and `.agents/skills/*/SKILL.md`.
- **Codex / OpenCode / other agents:** Read `AGENTS.md` directly and open relevant `.agents/skills/gitoutbox-*/SKILL.md` files on demand. Legacy local `.opencode/` and `.agents/AGENTS.md` remain gitignored.

## 3. Context Management, Verification & Handover
- Load only the files relevant to the current subphase; avoid repeatedly rereading unchanged files or running unnecessary full builds.
- Label every status claim accurately: `runtime-verified`, `test-verified`, or `code-verified`.
- Never claim a test, workflow, or runtime check passed unless it actually ran.
- On handover, record completed work, exact test results, remaining blockers, and modified files in the active phase progress document.
- Do not add dependencies without confirming a real problem and checking compatibility with React 19 / TS 7 / Vite 8 / Tauri 2.

## 4. Optional External Integrations Evaluation

> No external MCP servers or third-party skills were installed in Phase 2.

| Integration | Classification | When to Use vs Local Repo |
|---|---|---|
| **Context7 MCP** | **Recommended now** (optional dev plugin) | Verifying current docs/API compatibility for Tauri 2, React 19, Vite 8, Biome, Vitest. Use local source first for repo behavior. |
| **GitHub MCP** | **Optional** | Triaging PRs, Dependabot branches, or CI run logs once workflows run on GitHub. |
| **Playwright MCP** | **Recommended later** | Browser-mode UI debugging during Phase 4 redesign (never replaces Tauri desktop E2E). |
| **Figma MCP** | **Optional / Requires verification** | Only relevant if Phase 3 design artifacts live in Figma. |
| **UI/UX Pro Max** | **Redundant / Optional** | GitOutbox's design constraints come from the PRD and Phase 3 tokens — avoid generic dashboard patterns. |
| **React Best Practices** | **Optional** | General reference; must never override `AGENTS.md` or `gitoutbox-frontend`. |
