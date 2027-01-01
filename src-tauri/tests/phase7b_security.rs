//! Targeted defensive security regression tests for Phase 7B.
//!
//! Strictly uses disposable temporary directories and repositories.
//! Never touches personal repos or production `%APPDATA%`.

use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::{SystemTime, UNIX_EPOCH};

use gitoutbox_core::push;
use gitoutbox_lib::db::Db;
use gitoutbox_lib::logging::{build_diagnostics_bundle, export_bundle_to_file, redact_for_logs};
use gitoutbox_lib::sandbox::{validate_sandbox_path, SANDBOX_MARKER_FILE};
use gitoutbox_lib::validation;

fn temp_dir(label: &str) -> PathBuf {
    static COUNTER: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(1);
    let n = COUNTER.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    let ts = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_nanos();
    let dir = std::env::temp_dir().join(format!(
        "gitoutbox-7b-{label}-{}-{ts}-{n}",
        std::process::id()
    ));
    fs::create_dir_all(&dir).unwrap();
    dir
}

fn init_disposable_repo(dir: &Path) {
    let run = |args: &[&str]| {
        let out = Command::new("git")
            .arg("-C")
            .arg(dir)
            .args(args)
            .output()
            .unwrap();
        assert!(
            out.status.success(),
            "git {:?} failed: {}",
            args,
            String::from_utf8_lossy(&out.stderr)
        );
    };
    run(&["init", "-b", "main"]);
    run(&["config", "user.name", "Test User"]);
    run(&["config", "user.email", "test@example.invalid"]);
    fs::write(dir.join("README.md"), "hello\n").unwrap();
    run(&["--literal-pathspecs", "add", "--", "README.md"]);
    run(&["commit", "-m", "init"]);
}

#[test]
fn validators_enforce_strict_ipc_boundaries() {
    assert!(validation::validate_positive_id("repo_id", 1).is_ok());
    assert!(validation::validate_positive_id("repo_id", 0).is_err());
    assert!(validation::validate_positive_id("repo_id", -5).is_err());

    assert!(validation::validate_branch_name("main").is_ok());
    assert!(validation::validate_branch_name("feature/phase-7b_hardening").is_ok());
    assert!(validation::validate_branch_name("").is_err());
    assert!(validation::validate_branch_name("--exec=bad").is_err());
    assert!(validation::validate_branch_name("a..b").is_err());
    assert!(validation::validate_branch_name("a//b").is_err());
    assert!(validation::validate_branch_name("branch.lock").is_err());
    assert!(validation::validate_branch_name("bad name").is_err());
    assert!(validation::validate_branch_name("bad@{1}").is_err());

    assert!(validation::validate_remote_name("origin").is_ok());
    assert!(validation::validate_remote_name("upstream-1").is_ok());
    assert!(validation::validate_remote_name("-u").is_err());
    assert!(validation::validate_remote_name("https://example.com/repo.git").is_err());
    assert!(validation::validate_remote_name("org/repo").is_err());
    assert!(validation::validate_remote_name("user@host").is_err());

    let sha1 = "0123456789abcdef0123456789abcdef01234567";
    let sha256 = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
    assert!(validation::validate_full_oid(sha1).is_ok());
    assert!(validation::validate_full_oid(sha256).is_ok());
    assert!(validation::validate_full_oid("01234567").is_err());
    assert!(validation::validate_full_oid("zzzz456789abcdef0123456789abcdef01234567").is_err());

    assert!(validation::validate_schedule_timestamp(1_800_000_000).is_ok());
    assert!(validation::validate_schedule_timestamp(100).is_err());
    assert!(validation::validate_schedule_timestamp(9_000_000_000).is_err());

    assert!(validation::validate_external_url("https://github.com/i-ayushsingh/gitoutbox").is_ok());
    assert!(validation::validate_external_url(
        "https://github.com/i-ayushsingh/gitoutbox/releases/tag/v0.2.3"
    )
    .is_ok());
    assert!(validation::validate_external_url("http://github.com/i-ayushsingh/gitoutbox").is_err());
    assert!(validation::validate_external_url("https://evil.example/phish").is_err());
    assert!(validation::validate_external_url("javascript:alert(1)").is_err());
}

#[test]
fn export_path_validation_and_atomic_write() {
    let root = temp_dir("export");
    let app_data = root.join("appdata");
    let repo = root.join("repo");
    let out_dir = root.join("downloads");
    fs::create_dir_all(&app_data).unwrap();
    fs::create_dir_all(&repo).unwrap();
    fs::create_dir_all(&out_dir).unwrap();

    // Relative path rejected
    assert!(validation::validate_export_path(
        Path::new("diag.json"),
        &app_data,
        std::slice::from_ref(&repo)
    )
    .is_err());

    // Non-JSON extension rejected
    assert!(validation::validate_export_path(
        &out_dir.join("diag.txt"),
        &app_data,
        std::slice::from_ref(&repo)
    )
    .is_err());

    // Database filename rejected
    assert!(validation::validate_export_path(
        &out_dir.join("gitoutbox.db.json"),
        &app_data,
        std::slice::from_ref(&repo)
    )
    .is_err());

    // Inside registered repository rejected
    assert!(validation::validate_export_path(
        &repo.join("diag.json"),
        &app_data,
        std::slice::from_ref(&repo)
    )
    .is_err());

    // Inside app_data outside diagnostics/ rejected
    assert!(validation::validate_export_path(
        &app_data.join("secret.json"),
        &app_data,
        std::slice::from_ref(&repo)
    )
    .is_err());

    // Inside app_data/diagnostics/ allowed
    let diag_inside = app_data.join("diagnostics").join("bundle.json");
    assert!(
        validation::validate_export_path(&diag_inside, &app_data, std::slice::from_ref(&repo))
            .is_ok()
    );

    // Outside repo & app_data allowed, and atomic write leaves no temp sibling
    let valid_dest = out_dir.join("bundle.json");
    let validated =
        validation::validate_export_path(&valid_dest, &app_data, std::slice::from_ref(&repo))
            .unwrap();
    let db = Db::open(&app_data.join("gitoutbox.db")).unwrap();
    let bundle = build_diagnostics_bundle(&db, false);
    export_bundle_to_file(&bundle, &validated).unwrap();

    let contents = fs::read_to_string(&validated).unwrap();
    let parsed: serde_json::Value = serde_json::from_str(&contents).unwrap();
    assert!(parsed.get("privacy_notice").is_some());
    assert!(parsed.get("sandbox_mode").is_some());

    let leftovers: Vec<_> = fs::read_dir(&out_dir)
        .unwrap()
        .filter_map(|e| e.ok())
        .filter(|e| e.file_name().to_string_lossy().contains(".tmp-"))
        .collect();
    assert!(leftovers.is_empty(), "temp sibling should be cleaned up");

    let _ = fs::remove_dir_all(&root);
}

#[test]
fn redact_for_logs_scrubs_multiple_secrets_and_handles_unicode() {
    let line = "clé=héllo ghp_firstSecret111 ghp_secondSecret222 azp_azureSecret npm_nodeToken AKIAIOSFODNN7EXAMPLE access_token=tok_abc&client_secret=cli_xyz Authorization: Bearer eyJhbGciOiJIUzI1NiJ9";
    let redacted = redact_for_logs(line);

    for secret in [
        "firstSecret111",
        "secondSecret222",
        "azureSecret",
        "nodeToken",
        "IOSFODNN7EXAMPLE",
        "tok_abc",
        "cli_xyz",
        "eyJhbGciOiJIUzI1NiJ9",
    ] {
        assert!(
            !redacted.contains(secret),
            "secret '{secret}' leaked in: {redacted}"
        );
    }
    assert!(redacted.contains("[REDACTED]"));
    assert!(redacted.contains("héllo"));
}

#[test]
fn sandbox_validation_fails_closed_on_unsafe_paths() {
    let root = temp_dir("sandbox");
    let prod = root.join("prod_appdata");
    let child_of_prod = prod.join("sub");
    let valid_tmp = root.join("isolated");
    fs::create_dir_all(&child_of_prod).unwrap();
    fs::create_dir_all(&valid_tmp).unwrap();

    assert!(validate_sandbox_path("", Some(&prod)).is_err());
    assert!(validate_sandbox_path("relative/sandbox", Some(&prod)).is_err());
    assert!(validate_sandbox_path(prod.to_str().unwrap(), Some(&prod)).is_err());
    assert!(validate_sandbox_path(child_of_prod.to_str().unwrap(), Some(&prod)).is_err());
    assert!(validate_sandbox_path(root.to_str().unwrap(), Some(&prod)).is_err());

    let accepted = validate_sandbox_path(valid_tmp.to_str().unwrap(), Some(&prod)).unwrap();
    assert_eq!(accepted, fs::canonicalize(&valid_tmp).unwrap());

    // Directory outside temp with explicit marker is accepted if not overlapping prod.
    // (Under temp we still verify marker presence doesn't break validation.)
    fs::write(valid_tmp.join(SANDBOX_MARKER_FILE), "sandbox\n").unwrap();
    assert!(validate_sandbox_path(valid_tmp.to_str().unwrap(), Some(&prod)).is_ok());

    let _ = fs::remove_dir_all(&root);
}

#[test]
fn remove_repository_is_atomic_and_blocks_uncertain_jobs() {
    let root = temp_dir("repo-remove");
    let db = Db::open(&root.join("test.db")).unwrap();
    let repo_dir = root.join("repo");
    fs::create_dir_all(&repo_dir).unwrap();
    init_disposable_repo(&repo_dir);

    let repo = db
        .add_repository(repo_dir.to_str().unwrap(), "repo")
        .unwrap();
    let job = db
        .create_commit_job(
            "job-uncertain-1",
            repo.id,
            None,
            "main",
            Some(1_800_000_000),
            "absolute",
            None,
        )
        .unwrap();
    db.update_delivery_job_status(job.id, "uncertain", "unknown", "no", None, Some("crash"))
        .unwrap();

    // Must block removal transactionally while uncertain job exists.
    assert!(db.remove_repository(repo.id).is_err());
    assert!(db.get_repository(repo.id).is_ok());

    // Once resolved/cancelled, removal succeeds atomically.
    db.update_delivery_job_status(job.id, "cancelled", "no", "no", None, None)
        .unwrap();
    assert!(db.remove_repository(repo.id).is_ok());
    assert!(db.get_repository(repo.id).is_err());

    let _ = fs::remove_dir_all(&root);
}

#[test]
fn readonly_push_inspection_succeeds_with_configured_fsmonitor_disabled() {
    let root = temp_dir("readonly-git");
    let repo = root.join("repo");
    fs::create_dir_all(&repo).unwrap();
    init_disposable_repo(&repo);

    // Configure a nonexistent fsmonitor command; if readonly inspection failed to pass
    // `-c core.fsmonitor=false`, Git would attempt to invoke this path.
    let marker = root.join("fsmonitor-ran.txt");
    let bad_helper = if cfg!(windows) {
        format!("cmd /c echo ran > \"{}\"", marker.display())
    } else {
        format!("touch \"{}\"", marker.display())
    };
    let status = Command::new("git")
        .arg("-C")
        .arg(&repo)
        .args(["config", "core.fsmonitor", &bad_helper])
        .status()
        .unwrap();
    assert!(status.success());

    let remotes = push::list_remotes(&repo).unwrap();
    assert!(remotes.is_empty());
    let commits = push::list_local_commits(&repo, Some("main"), 5).unwrap();
    assert_eq!(commits.len(), 1);
    assert!(
        !marker.exists(),
        "fsmonitor must not execute during read-only inspection"
    );

    let _ = fs::remove_dir_all(&root);
}

#[test]
fn tauri_config_and_capabilities_enforce_least_privilege() {
    let manifest_dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    let conf: serde_json::Value =
        serde_json::from_str(&fs::read_to_string(manifest_dir.join("tauri.conf.json")).unwrap())
            .unwrap();
    let csp = conf["app"]["security"]["csp"].as_str().unwrap();
    let dev_csp = conf["app"]["security"]["devCsp"].as_str().unwrap();

    assert!(csp.contains("default-src 'self'"));
    assert!(csp.contains("script-src 'self'"));
    assert!(!csp.contains("script-src 'self' 'unsafe-inline'"));
    assert!(!csp.contains("unsafe-eval"));
    assert!(csp.contains("connect-src ipc: http://ipc.localhost"));
    assert!(csp.contains("object-src 'none'"));
    assert!(dev_csp.contains("http://localhost:5173"));

    let caps: serde_json::Value = serde_json::from_str(
        &fs::read_to_string(manifest_dir.join("capabilities/default.json")).unwrap(),
    )
    .unwrap();
    let perms: Vec<&str> = caps["permissions"]
        .as_array()
        .unwrap()
        .iter()
        .filter_map(|v| v.as_str())
        .collect();
    assert!(!perms.contains(&"dialog:default"));
    assert!(perms.contains(&"dialog:allow-open"));
    assert!(perms.contains(&"core:default"));
    assert!(perms.contains(&"notification:default"));

    // Phase 9B production packaging assertions
    assert_eq!(conf["identifier"], "app.gitoutbox.desktop");
    assert_eq!(conf["bundle"]["publisher"], "GitOutbox");
    assert_eq!(conf["bundle"]["targets"], serde_json::json!(["nsis"]));
    assert_eq!(conf["bundle"]["windows"]["allowDowngrades"], false);
    assert_eq!(
        conf["bundle"]["windows"]["webviewInstallMode"]["type"],
        "embedBootstrapper"
    );
    assert_eq!(
        conf["bundle"]["windows"]["nsis"]["installMode"],
        "currentUser"
    );

    let preview: serde_json::Value = serde_json::from_str(
        &fs::read_to_string(manifest_dir.join("tauri.preview.conf.json")).unwrap(),
    )
    .unwrap();
    assert_eq!(preview["identifier"], "app.gitoutbox.preview");
    assert_eq!(preview["productName"], "GitOutbox Preview");
    assert_eq!(preview["version"], conf["version"]);
    assert_eq!(preview["bundle"]["publisher"], "GitOutbox");
}
