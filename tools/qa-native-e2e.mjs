#!/usr/bin/env node
/**
 * Reproducible Native Windows WebView2 E2E Verification Harness (Phase 8D).
 *
 * Uses ONLY the dedicated `target/qa-native/release/gitoutbox.exe` artifact
 * (never `target/release/` or `target/debug/`). Fails closed unless:
 *   1. The executable resides strictly inside `target/qa-native/`.
 *   2. `target/qa-native/qa-build-manifest.json` matches the binary SHA-256 and current `dist/`.
 *   3. Live `--gitoutbox-build-info` JSON reports `test_isolation: true`,
 *      `custom_protocol: true`, and `require_sandbox: true`.
 *   4. Sandbox storage is validated and disjoint from production `%APPDATA%`.
 *
 * Runs over an OS-assigned ephemeral loopback port (127.0.0.1:0) via Node 22+
 * built-in WebSocket (zero runtime or dev dependencies added).
 *
 * Usage:
 *   npm run qa:native:build
 *   npm run qa:native
 *
 * Optional flags:
 *   --sandbox-dir <abs-path>   Use & preserve a caller-supplied sandbox directory
 *   --shots-dir <abs-path>     Save native WebView2 PNG screenshots into this directory
 */

import { execFileSync, spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "..");
const QA_TARGET_ROOT = path.join(REPO_ROOT, "target", "qa-native");
const QA_EXE = path.join(QA_TARGET_ROOT, "release", "gitoutbox.exe");
const QA_MANIFEST = path.join(QA_TARGET_ROOT, "qa-build-manifest.json");
const DIST_INDEX = path.join(REPO_ROOT, "dist", "index.html");
const PACKAGE_JSON = path.join(REPO_ROOT, "package.json");
const PROD_APP_DATA = process.env.APPDATA
  ? path.join(process.env.APPDATA, "app.gitoutbox.desktop")
  : null;

function parseArgs(argv) {
  const opts = { sandboxDir: null, shotsDir: null };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--sandbox-dir" && argv[i + 1]) {
      opts.sandboxDir = path.resolve(argv[++i]);
    } else if (argv[i] === "--shots-dir" && argv[i + 1]) {
      opts.shotsDir = path.resolve(argv[++i]);
    } else {
      throw new Error(`Unknown or incomplete flag: ${argv[i]}`);
    }
  }
  return opts;
}

function sha256File(filePath) {
  const hash = crypto.createHash("sha256");
  hash.update(fs.readFileSync(filePath));
  return hash.digest("hex");
}

function pathsOverlap(a, b) {
  const na = path.resolve(a).toLowerCase().replace(/[\\/]+$/, "");
  const nb = path.resolve(b).toLowerCase().replace(/[\\/]+$/, "");
  return (
    na === nb || na.startsWith(nb + path.sep) || nb.startsWith(na + path.sep)
  );
}

function verifyQaArtifact() {
  if (!fs.existsSync(QA_EXE)) {
    throw new Error(
      `Missing dedicated QA binary: ${QA_EXE}. Run 'npm run qa:native:build' first.`,
    );
  }
  if (!fs.existsSync(QA_MANIFEST)) {
    throw new Error(
      `Missing QA build manifest: ${QA_MANIFEST}. Run 'npm run qa:native:build' first.`,
    );
  }
  const resolvedExe = fs.realpathSync(QA_EXE);
  const resolvedRoot = fs.realpathSync(QA_TARGET_ROOT);
  if (
    !resolvedExe
      .toLowerCase()
      .startsWith(resolvedRoot.toLowerCase() + path.sep)
  ) {
    throw new Error(
      `Refusing to launch executable outside target/qa-native/: ${resolvedExe}`,
    );
  }

  const manifest = JSON.parse(
    fs.readFileSync(QA_MANIFEST, "utf8").replace(/^\uFEFF/, ""),
  );
  const actualSha = sha256File(resolvedExe);
  if (actualSha !== manifest.exe_sha256) {
    throw new Error(
      `QA artifact SHA-256 mismatch (stale or replaced). Expected ${manifest.exe_sha256}, got ${actualSha}. Re-run 'npm run qa:native:build'.`,
    );
  }

  const pkg = JSON.parse(fs.readFileSync(PACKAGE_JSON, "utf8"));
  if (!fs.existsSync(DIST_INDEX)) {
    throw new Error(`Missing dist/index.html. Run 'npm run qa:native:build'.`);
  }
  const distHtml = fs.readFileSync(DIST_INDEX, "utf8");
  const entryMatch = distHtml.match(/assets\/(index-[^"]+\.js)/);
  if (!entryMatch || entryMatch[1] !== manifest.dist_entry) {
    throw new Error(
      `QA artifact is stale vs dist/index.html (manifest=${manifest.dist_entry}, dist=${entryMatch?.[1] || "unknown"}). Re-run 'npm run qa:native:build'.`,
    );
  }

  const infoFile = path.join(
    os.tmpdir(),
    `gitoutbox-build-info-${process.pid}-${Date.now()}.json`,
  );
  let infoRaw;
  try {
    execFileSync(resolvedExe, ["--gitoutbox-build-info", infoFile], {
      timeout: 10000,
    });
    if (!fs.existsSync(infoFile)) {
      throw new Error("QA binary did not emit build info JSON.");
    }
    infoRaw = fs.readFileSync(infoFile, "utf8").trim();
  } finally {
    try {
      fs.rmSync(infoFile, { force: true });
    } catch {}
  }
  const info = JSON.parse(infoRaw);
  if (
    info.name !== "gitoutbox" ||
    info.version !== pkg.version ||
    info.test_isolation !== true ||
    info.custom_protocol !== true ||
    info.require_sandbox !== true
  ) {
    throw new Error(
      `QA binary failed machine-readable build identity verification: ${infoRaw}`,
    );
  }
  return { exe: resolvedExe, info, manifest };
}

function assertFailClosedGuards(exe) {
  const cases = [
    { name: "missing sandbox", env: { GITOUTBOX_TEST_APP_DATA_DIR: undefined } },
    { name: "empty sandbox", env: { GITOUTBOX_TEST_APP_DATA_DIR: "   " } },
    {
      name: "relative sandbox",
      env: { GITOUTBOX_TEST_APP_DATA_DIR: "relative/unsafe-dir" },
    },
  ];
  if (PROD_APP_DATA) {
    cases.push({
      name: "production-overlapping sandbox",
      env: { GITOUTBOX_TEST_APP_DATA_DIR: PROD_APP_DATA },
    });
  }
  for (const c of cases) {
    const childEnv = { ...process.env };
    if (c.env.GITOUTBOX_TEST_APP_DATA_DIR === undefined) {
      delete childEnv.GITOUTBOX_TEST_APP_DATA_DIR;
    } else {
      childEnv.GITOUTBOX_TEST_APP_DATA_DIR = c.env.GITOUTBOX_TEST_APP_DATA_DIR;
    }
    let failed = false;
    try {
      execFileSync(exe, [], {
        env: childEnv,
        timeout: 10000,
        stdio: "pipe",
      });
    } catch (err) {
      failed = err.status === 2;
      if (!failed) {
        throw new Error(
          `Guard case '${c.name}' exited with unexpected status ${err.status}`,
        );
      }
    }
    if (!failed) {
      throw new Error(
        `CRITICAL: Guard case '${c.name}' did NOT fail closed with exit code 2!`,
      );
    }
  }
  console.log(
    `[qa-native] Fail-closed guards verified (${cases.length} unsafe launch cases rejected with exit 2).`,
  );
}

async function allocateLoopbackPort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      const port = typeof addr === "object" && addr ? addr.port : 0;
      srv.close((err) => (err ? reject(err) : resolve(port)));
    });
  });
}

function makeTempDir(label) {
  const dir = path.join(
    os.tmpdir(),
    `gitoutbox-qa-${label}-${process.pid}-${Date.now()}`,
  );
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function latestMtimeMs(dir) {
  if (!dir || !fs.existsSync(dir)) return null;
  let latest = 0;
  const walk = (p) => {
    for (const ent of fs.readdirSync(p, { withFileTypes: true })) {
      const full = path.join(p, ent.name);
      try {
        const st = fs.statSync(full);
        if (st.mtimeMs > latest) latest = st.mtimeMs;
        if (ent.isDirectory()) walk(full);
      } catch {}
    }
  };
  walk(dir);
  return latest;
}

function git(cwd, args) {
  return execFileSync("git", ["-C", cwd, ...args], {
    encoding: "utf8",
    env: { ...process.env, GIT_TERMINAL_PROMPT: "0", LC_ALL: "C" },
  }).trim();
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function killSandboxChildren(sandboxDir) {
  if (process.platform !== "win32") return;
  try {
    const escaped = sandboxDir.replace(/'/g, "''");
    execFileSync(
      "powershell",
      [
        "-NoProfile",
        "-Command",
        `Get-CimInstance Win32_Process -Filter "Name='msedgewebview2.exe'" | Where-Object { $_.CommandLine -and $_.CommandLine.Contains('${escaped}') } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }`,
      ],
      { stdio: "ignore" },
    );
  } catch {}
}

class CdpClient {
  constructor(wsUrl) {
    this.ws = new WebSocket(wsUrl);
    this.nextId = 1;
    this.pending = new Map();
    this.ready = new Promise((resolve, reject) => {
      this.ws.addEventListener("open", resolve);
      this.ws.addEventListener("error", reject);
    });
    this.ws.addEventListener("message", (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(JSON.stringify(msg.error)));
        else resolve(msg.result);
      }
    });
  }
  async send(method, params = {}) {
    await this.ready;
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`CDP timeout: ${method}`));
      }, 25000);
      this.pending.set(id, {
        resolve: (v) => {
          clearTimeout(timer);
          resolve(v);
        },
        reject: (e) => {
          clearTimeout(timer);
          reject(e);
        },
      });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }
  async eval(expression) {
    const res = await this.send("Runtime.evaluate", {
      expression,
      awaitPromise: true,
      returnByValue: true,
    });
    if (res.exceptionDetails) {
      throw new Error(
        `JS exception: ${res.exceptionDetails.text} ${res.exceptionDetails.exception?.description || ""}`,
      );
    }
    return res.result?.value;
  }
  async invoke(cmd, args = {}) {
    return this.eval(`(async () => {
      try {
        const r = await window.__TAURI_INTERNALS__.invoke(${JSON.stringify(cmd)}, ${JSON.stringify(args)});
        return { ok: true, res: r };
      } catch (e) {
        return { ok: false, err: typeof e === 'string' ? e : (e?.message || JSON.stringify(e)) };
      }
    })()`);
  }
  async screenshot(shotsDir, name) {
    if (!shotsDir) return;
    fs.mkdirSync(shotsDir, { recursive: true });
    const { data } = await this.send("Page.captureScreenshot", {
      format: "png",
    });
    const out = path.join(shotsDir, name);
    fs.writeFileSync(out, Buffer.from(data, "base64"));
    console.log(`[qa-native] Screenshot: ${out}`);
  }
  close() {
    try {
      this.ws.close();
    } catch {}
  }
}

async function launchIsolatedApp(exe, sandboxDir) {
  const cdpPort = await allocateLoopbackPort();
  const wvDir = path.join(sandboxDir, "webview");
  fs.mkdirSync(wvDir, { recursive: true });
  const env = {
    ...process.env,
    GITOUTBOX_TEST_APP_DATA_DIR: sandboxDir,
    WEBVIEW2_USER_DATA_FOLDER: wvDir,
    WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${cdpPort} --remote-debugging-address=127.0.0.1`,
  };
  const proc = spawn(exe, [], { env, stdio: "ignore" });
  // Ensure debugging vars are never retained in parent process state.
  delete env.WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS;

  let target = null;
  for (let i = 0; i < 40; i++) {
    await sleep(300);
    try {
      const list = await (
        await fetch(`http://127.0.0.1:${cdpPort}/json/list`)
      ).json();
      target = list.find((t) => t.type === "page") || list[0];
      if (target?.webSocketDebuggerUrl) break;
    } catch {}
  }
  if (!target) {
    throw new Error(
      `CDP endpoint did not appear on loopback port ${cdpPort}`,
    );
  }
  const cdp = new CdpClient(target.webSocketDebuggerUrl);
  await cdp.send("Page.enable");
  await cdp.send("Runtime.enable");
  return { proc, cdp, cdpPort };
}

async function stopApp(proc, cdp, sandboxDir) {
  if (cdp) cdp.close();
  if (proc && proc.exitCode === null) {
    proc.kill();
    await sleep(1000);
  }
  killSandboxChildren(sandboxDir);
  await sleep(600);
}

async function waitForText(cdp, substring, timeoutMs = 15000) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    const txt = (await cdp.eval("document.body?.innerText || ''")) || "";
    if (txt.includes(substring)) return txt;
    await sleep(300);
  }
  throw new Error(`Timed out waiting for UI text: "${substring}"`);
}

async function clickByText(cdp, text) {
  const hit = await cdp.eval(`(() => {
    const target = ${JSON.stringify(text)}.toLowerCase();
    const els = [...document.querySelectorAll('button, [role="button"], [role="tab"], a')];
    const el = els.find(x => !x.disabled && ((x.innerText || '').trim().toLowerCase().includes(target) || (x.getAttribute('aria-label') || '').toLowerCase().includes(target)));
    if (!el) return null;
    el.click();
    return (el.innerText || el.getAttribute('aria-label') || '').trim();
  })()`);
  if (!hit) throw new Error(`Control not found: "${text}"`);
  return hit;
}

async function run() {
  const opts = parseArgs(process.argv.slice(2));
  const { exe, info } = verifyQaArtifact();
  console.log(
    `[qa-native] Verified dedicated artifact: ${exe} (${JSON.stringify(info)})`,
  );

  // Confirm the binary itself fails closed on unsafe/missing sandbox configs.
  assertFailClosedGuards(exe);

  const prodBefore = latestMtimeMs(PROD_APP_DATA);

  let sandboxOwned = false;
  let sandboxDir = opts.sandboxDir;
  if (sandboxDir) {
    if (PROD_APP_DATA && pathsOverlap(sandboxDir, PROD_APP_DATA)) {
      throw new Error(
        `Refusing to use --sandbox-dir overlapping production storage: ${sandboxDir}`,
      );
    }
    fs.mkdirSync(sandboxDir, { recursive: true });
    fs.writeFileSync(path.join(sandboxDir, ".gitoutbox-test-sandbox"), "");
  } else {
    sandboxDir = makeTempDir("sandbox");
    sandboxOwned = true;
    fs.writeFileSync(path.join(sandboxDir, ".gitoutbox-test-sandbox"), "");
    fs.writeFileSync(
      path.join(sandboxDir, ".gitoutbox-launcher-owned"),
      "created-by-qa-native-e2e.mjs",
    );
  }

  const repoDir = makeTempDir("repo");
  const bareRemote = makeTempDir("bare");
  let app = null;

  try {
    git(bareRemote, ["init", "--bare", "-b", "main"]);
    git(repoDir, ["init", "-b", "main"]);
    git(repoDir, ["config", "user.name", "GitOutbox QA"]);
    git(repoDir, ["config", "user.email", "qa@example.invalid"]);
    git(repoDir, ["config", "core.autocrlf", "false"]);
    git(repoDir, ["config", "commit.gpgsign", "false"]);
    git(repoDir, ["remote", "add", "origin", bareRemote]);

    fs.writeFileSync(path.join(repoDir, "README.md"), "# Disposable QA Repo\n");
    fs.writeFileSync(path.join(repoDir, "unrelated.txt"), "base\n");
    git(repoDir, [
      "--literal-pathspecs",
      "add",
      "--",
      "README.md",
      "unrelated.txt",
    ]);
    git(repoDir, ["commit", "-m", "chore: initial commit"]);
    git(repoDir, ["push", "-u", "origin", "main"]);

    fs.writeFileSync(
      path.join(repoDir, "feature.txt"),
      "CONTENT_A_SNAPSHOT\nline two\n",
    );
    fs.writeFileSync(
      path.join(repoDir, "unrelated.txt"),
      "UNRELATED_STAGED_VALUE\n",
    );
    git(repoDir, ["--literal-pathspecs", "add", "--", "unrelated.txt"]);

    // 1. Launch real bundled qa-native binary on ephemeral loopback port.
    app = await launchIsolatedApp(exe, sandboxDir);
    await waitForText(app.cdp, "GitOutbox", 15000);
    const diag = await app.cdp.invoke("get_diagnostics_summary");
    if (!diag.ok || !diag.res.sandbox_mode) {
      throw new Error(
        `App did not report sandbox_mode=true: ${JSON.stringify(diag)}`,
      );
    }
    await app.cdp.screenshot(opts.shotsDir, "01-onboarding.png");

    // 2. Register disposable repo via IPC (OS folder picker is outside DOM scope).
    const addRes = await app.cdp.invoke("add_repository", { path: repoDir });
    if (!addRes.ok) throw new Error(`add_repository failed: ${addRes.err}`);
    const repo = addRes.res.repository || addRes.res;

    // 3. Real DOM navigation: dismiss onboarding, select repo, inspect diff.
    await app.cdp.send("Page.reload");
    await waitForText(app.cdp, "Skip setup", 15000);
    await clickByText(app.cdp, "Skip setup");
    const repoPrefix = "gitoutbox-qa-repo";
    await waitForText(app.cdp, repoPrefix, 15000);
    await clickByText(app.cdp, repoPrefix);
    await waitForText(app.cdp, "Changes", 10000);
    await clickByText(app.cdp, "Changes");
    await waitForText(app.cdp, "feature.txt", 10000);
    await app.cdp.screenshot(opts.shotsDir, "02-changes.png");

    const clickedFile = await app.cdp.eval(`(() => {
      const el = [...document.querySelectorAll('button, [role="option"], [role="treeitem"], div, span')]
        .find(n => n.children.length === 0 && (n.textContent || '').trim() === 'feature.txt');
      if (el) { el.click(); return true; }
      return false;
    })()`);
    if (!clickedFile) throw new Error("Could not click feature.txt in DOM");
    await waitForText(app.cdp, "CONTENT_A_SNAPSHOT", 10000);
    await app.cdp.screenshot(opts.shotsDir, "03-diff.png");

    // 4-5. Create draft, capture immutable snapshot A, schedule via IPC.
    const createRes = await app.cdp.invoke("create_queue_item", {
      repository_id: repo.id,
      target_branch: "main",
      title: "feat: native e2e snapshot A",
      commit_message: "feat: native e2e snapshot A",
      files: [
        { path: "feature.txt", original_path: null, change_type: "untracked" },
      ],
    });
    if (!createRes.ok)
      throw new Error(`create_queue_item failed: ${createRes.err}`);
    const itemId = createRes.res;

    const snapRes = await app.cdp.invoke("create_draft_snapshot", {
      item_id: itemId,
    });
    if (!snapRes.ok)
      throw new Error(`create_draft_snapshot failed: ${snapRes.err}`);

    const dueTs = Math.floor(Date.now() / 1000) + 2;
    const schedRes = await app.cdp.invoke("schedule_items", {
      repository_id: repo.id,
      assignments: [{ item_id: itemId, scheduled_time: dueTs }],
      repo_path: repoDir,
    });
    if (!schedRes.ok) throw new Error(`schedule_items failed: ${schedRes.err}`);

    // 6. Mutate working-tree file to B before scheduler fires.
    fs.writeFileSync(
      path.join(repoDir, "feature.txt"),
      "CONTENT_B_WORKING_TREE\nmodified later\n",
    );

    // 7. Wait for real 5s background scheduler execution.
    let finalItem = null;
    for (let i = 0; i < 25; i++) {
      await sleep(1000);
      const q = await app.cdp.invoke("get_queue_item", { id: itemId });
      if (
        q.ok &&
        q.res &&
        ["Completed", "Paused", "Failed"].includes(q.res.status)
      ) {
        finalItem = q.res;
        break;
      }
    }
    if (!finalItem || finalItem.status !== "Completed") {
      throw new Error(
        `Scheduler did not complete item: ${JSON.stringify(finalItem)}`,
      );
    }

    // 8-10. Independent Git verification.
    const commitCount = git(repoDir, ["rev-list", "--count", "HEAD"]);
    const committedHead = git(repoDir, ["rev-parse", "HEAD"]);
    const committedContent = git(repoDir, ["show", "HEAD:feature.txt"]);
    const diskContent = fs
      .readFileSync(path.join(repoDir, "feature.txt"), "utf8")
      .trim();
    const stagedFiles = git(repoDir, ["diff", "--cached", "--name-only"]);
    const stagedContent = git(repoDir, ["show", ":unrelated.txt"]);
    if (commitCount !== "2")
      throw new Error(`Expected 2 commits, got ${commitCount}`);
    if (!committedContent.includes("CONTENT_A_SNAPSHOT"))
      throw new Error(`Committed content mismatch: ${committedContent}`);
    if (!diskContent.includes("CONTENT_B_WORKING_TREE"))
      throw new Error(`Disk content overwritten: ${diskContent}`);
    if (
      stagedFiles !== "unrelated.txt" ||
      !stagedContent.includes("UNRELATED_STAGED_VALUE")
    ) {
      throw new Error(
        `Unrelated staged content altered: ${stagedFiles} / ${stagedContent}`,
      );
    }

    // 11-12. Explicit-OID push to disposable local bare remote.
    const pushRes = await app.cdp.invoke("execute_push_existing_now", {
      repository_id: repo.id,
      target_branch: "main",
      remote_name: "origin",
      commit_oid: committedHead,
    });
    if (!pushRes.ok) throw new Error(`Push failed: ${pushRes.err}`);
    const remoteMain = git(bareRemote, ["rev-parse", "refs/heads/main"]);
    if (remoteMain !== committedHead) {
      throw new Error(
        `Remote OID mismatch: expected ${committedHead}, got ${remoteMain}`,
      );
    }

    await clickByText(app.cdp, "Outbox");
    await sleep(800);
    await app.cdp.screenshot(opts.shotsDir, "04-outbox-completed.png");
    await clickByText(app.cdp, "Activity");
    await sleep(800);
    await app.cdp.screenshot(opts.shotsDir, "05-activity.png");

    // 13-14. Restart against same sandbox & verify zero duplicate commits.
    await stopApp(app.proc, app.cdp, sandboxDir);
    app = await launchIsolatedApp(exe, sandboxDir);
    await waitForText(app.cdp, "GitOutbox", 15000);
    await sleep(7500);
    if (git(repoDir, ["rev-list", "--count", "HEAD"]) !== "2") {
      throw new Error("Duplicate commit created after restart!");
    }
    if (git(repoDir, ["rev-parse", "HEAD"]) !== committedHead) {
      throw new Error("HEAD changed after restart!");
    }
    if (git(bareRemote, ["rev-parse", "refs/heads/main"]) !== committedHead) {
      throw new Error("Bare remote ref changed after restart!");
    }
    await app.cdp.screenshot(opts.shotsDir, "06-post-restart.png");

    const prodAfter = latestMtimeMs(PROD_APP_DATA);
    const prodUnchanged = prodBefore === prodAfter;
    if (!prodUnchanged) {
      throw new Error(
        `CRITICAL: Production storage timestamp changed (${prodBefore} -> ${prodAfter})!`,
      );
    }

    console.log(
      `[qa-native] PASS: 14-step snapshot -> schedule -> commit A / keep disk B / keep staged -> push OID (${committedHead.slice(0, 8)}) -> restart persistence.`,
    );
    console.log(
      `[qa-native] Production storage unchanged: ${prodUnchanged} | Loopback CDP port cleaned up.`,
    );
    console.log(
      `[qa-native] Scope note: DOM-driven (onboarding, repo switch, Changes, diff viewer, Outbox, Activity); IPC-driven (add_repository, create_queue_item, create_draft_snapshot, schedule_items, execute_push_existing_now); OS native folder picker & tray quit dialog remain manual.`,
    );
  } finally {
    if (app) await stopApp(app.proc, app.cdp, sandboxDir);
    const toClean = [repoDir, bareRemote];
    if (
      sandboxOwned &&
      fs.existsSync(path.join(sandboxDir, ".gitoutbox-launcher-owned"))
    ) {
      toClean.push(sandboxDir);
    }
    for (const d of toClean) {
      try {
        fs.rmSync(d, { recursive: true, force: true });
      } catch (e) {
        console.warn(`[qa-native] Cleanup warning for ${d}: ${e.message}`);
      }
    }
  }
}

run().catch((err) => {
  console.error("[qa-native] FAILED:", err.message);
  process.exit(1);
});
