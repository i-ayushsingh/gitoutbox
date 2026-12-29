# Phase 0.5B — Dependency Security Triage

**Date:** 2026-12-29  
**Branch:** `next` @ `bf326fc`  
**Commands executed:** `npm audit --json` (exit `1`), `npm audit --omit=dev --json` (exit `0`).

---

## 1. Summary

| Scope | Info | Low | Moderate | High | Critical | Total |
|---|---:|---:|---:|---:|---:|---:|
| **All dependencies (`npm audit`)** | 0 | 0 | 0 | 0 | **1** | **1** |
| **Production only (`npm audit --omit=dev`)** | 0 | 0 | 0 | 0 | **0** | **0** |

---

## 2. Vulnerability Detail

- **Affected package:** `vite` (currently `8.3.6`, vulnerable range `8.3.0 - 8.3.6`)
- **Dependency type:** **Direct `devDependency`** (`package.json` `"vite": "^8.3.6"`)
- **Dependency chain:** `gitoutbox` → `vite@8.3.6`
- **Advisory:** [`GHSA-p4f5-76q4-ffq7`](https://github.com/advisories/GHSA-p4f5-76q4-ffq7) — *Vite: Network-exposed development server permits remote code execution* (`CWE-116`, severity: `critical`)
- **Exposure:** **Development-only.** Only affects network-exposed `vite` dev server. The shipped Tauri desktop app bundles static compiled assets (`dist/`) and does **not** ship Vite (`npm audit --omit=dev` reports **0 vulnerabilities**).
- **Predates `tsx@4.23.16` installation?** **Yes.** `vite@8.3.6` was already locked before Phase 0.5A.
- **Patched version:** `>=8.3.7` (non-breaking patch update; `fixAvailable: true`).
- **Remediation applied:** Patched `vite` from `8.3.6` → exact `8.3.7` (`npm install --save-dev --save-exact vite@8.3.7`, compatible with `tsx@4.23.16` and Node `22.14.0`). No breaking changes, no unrelated upgrades, never used `npm audit fix --force`.
- **Re-verification (`npm audit --json`):** `{"info":0,"low":0,"moderate":0,"high":0,"critical":0,"total":0}` (`found 0 vulnerabilities`).
