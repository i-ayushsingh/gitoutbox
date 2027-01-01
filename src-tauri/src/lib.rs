mod commands;
pub mod db;
pub mod error;
pub mod events;
pub mod execution;
pub mod logging;
pub mod sandbox;
pub mod scheduler_runtime;
pub mod snapshot_store;
pub mod validation;

use db::Db;
use tauri::menu::{MenuBuilder, MenuItemBuilder};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::Manager;
use tauri_plugin_dialog::DialogExt;
use tauri_plugin_notification::NotificationExt;

/// Shared lifecycle state coordinating graceful shutdown and scheduler pausing (Phase 5I).
#[derive(Clone)]
pub struct SchedulerState {
    paused: std::sync::Arc<std::sync::atomic::AtomicBool>,
    shutting_down: std::sync::Arc<std::sync::atomic::AtomicBool>,
    active_jobs: std::sync::Arc<std::sync::atomic::AtomicUsize>,
}

impl Default for SchedulerState {
    fn default() -> Self {
        Self::new(false)
    }
}

impl SchedulerState {
    pub fn new(initial_paused: bool) -> Self {
        Self {
            paused: std::sync::Arc::new(std::sync::atomic::AtomicBool::new(initial_paused)),
            shutting_down: std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false)),
            active_jobs: std::sync::Arc::new(std::sync::atomic::AtomicUsize::new(0)),
        }
    }

    pub fn is_paused(&self) -> bool {
        self.paused.load(std::sync::atomic::Ordering::Relaxed)
            || commands::SCHEDULER_PAUSED.load(std::sync::atomic::Ordering::Relaxed)
    }

    pub fn set_paused(&self, paused: bool) {
        self.paused
            .store(paused, std::sync::atomic::Ordering::Relaxed);
        commands::SCHEDULER_PAUSED.store(paused, std::sync::atomic::Ordering::Relaxed);
    }

    pub fn is_shutting_down(&self) -> bool {
        self.shutting_down
            .load(std::sync::atomic::Ordering::Acquire)
    }

    pub fn request_shutdown(&self) {
        self.shutting_down
            .store(true, std::sync::atomic::Ordering::Release);
    }

    pub fn enter_job(&self) -> bool {
        if self.is_shutting_down() {
            return false;
        }
        self.active_jobs
            .fetch_add(1, std::sync::atomic::Ordering::AcqRel);
        if self.is_shutting_down() {
            self.active_jobs
                .fetch_sub(1, std::sync::atomic::Ordering::AcqRel);
            return false;
        }
        true
    }

    pub fn leave_job(&self) {
        self.active_jobs
            .fetch_sub(1, std::sync::atomic::Ordering::AcqRel);
    }

    pub fn active_job_count(&self) -> usize {
        self.active_jobs.load(std::sync::atomic::Ordering::Acquire)
    }
}

/// Per-repository execution lock registry.
/// Prevents concurrent Git operations on the same repository.
#[derive(Clone)]
pub struct ExecutionLocks(
    std::sync::Arc<
        std::sync::Mutex<std::collections::HashMap<i64, std::sync::Arc<std::sync::Mutex<()>>>>,
    >,
);

/// Cached tray window preferences to avoid locking SQLite on every resize event.
pub static CLOSE_TO_TRAY: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(true);
pub static MINIMIZE_TO_TRAY: std::sync::atomic::AtomicBool =
    std::sync::atomic::AtomicBool::new(false);

impl Default for ExecutionLocks {
    fn default() -> Self {
        Self::new()
    }
}

impl ExecutionLocks {
    pub fn new() -> Self {
        Self(std::sync::Arc::new(std::sync::Mutex::new(
            std::collections::HashMap::new(),
        )))
    }

    /// Get or create a lock for the given repository ID.
    pub fn get_lock(&self, repo_id: i64) -> std::sync::Arc<std::sync::Mutex<()>> {
        let mut map = self.0.lock().unwrap_or_else(|e| e.into_inner());
        map.entry(repo_id)
            .or_insert_with(|| std::sync::Arc::new(std::sync::Mutex::new(())))
            .clone()
    }

    /// Evict a removed repository's lock entry so the registry cannot leak.
    pub fn remove_lock(&self, repo_id: i64) {
        let mut map = self.0.lock().unwrap_or_else(|e| e.into_inner());
        map.remove(&repo_id);
    }
}

/// Optional notification callback used by the scheduler and missed-schedule recovery.
pub type Notifier<'a> = &'a dyn Fn(&str, &str);

pub fn now_secs() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0)
}

pub fn handle_missed_schedules(db: &Db, notifier: Option<Notifier<'_>>) {
    let now = now_secs();
    let overdue_items = db.list_overdue_scheduled_items(now).unwrap_or_default();

    if overdue_items.is_empty() {
        return;
    }

    let policy = db.get_missed_schedule_policy();
    let notify_missed = db.get_app_preferences().notify_missed;
    let notifier = if notify_missed { notifier } else { None };
    let item_ids: Vec<i64> = overdue_items.iter().map(|(id, _, _)| *id).collect();

    match policy.as_str() {
        "skip" => {
            let _ = db.mark_items_skipped(&item_ids);
            for (id, title, _) in &overdue_items {
                let _ = db.add_activity_event(
                    "warning",
                    None,
                    Some(*id),
                    "missed_schedule_skipped",
                    &format!("Missed schedule for '{}' was skipped.", title),
                    None,
                );
            }
            if let Some(f) = notifier {
                f(
                    "Missed Schedule",
                    &format!("{} missed commits were skipped.", overdue_items.len()),
                );
            }
        }
        "ask" => {
            let _ = db.mark_items_paused(&item_ids, "MISSED_SCHEDULE: Pending user decision");
            for (id, title, _) in &overdue_items {
                let _ = db.add_activity_event(
                    "warning",
                    None,
                    Some(*id),
                    "missed_schedule_paused",
                    &format!(
                        "Missed schedule for '{}' paused. Pending user decision.",
                        title
                    ),
                    None,
                );
            }
            if let Some(f) = notifier {
                f(
                    "Missed Schedule",
                    &format!("{} missed commits require review.", overdue_items.len()),
                );
            }
        }
        "redistribute" => {
            let mut sorted = overdue_items.clone();
            sorted.sort_by_key(|(_, _, t)| *t);

            if let Some((_, _, first_t)) = sorted.first() {
                let target_start = now + 60;
                let shift = target_start - *first_t;
                let _ = db.shift_scheduled_times(&item_ids, shift);
                for (id, title, old_t) in &sorted {
                    let new_t = old_t + shift;
                    let _ = db.add_activity_event(
                        "info",
                        None,
                        Some(*id),
                        "missed_schedule_redistributed",
                        &format!("Redistributed '{}' from {} to {}.", title, old_t, new_t),
                        None,
                    );
                }
                if let Some(f) = notifier {
                    f(
                        "Missed Schedule",
                        &format!(
                            "{} missed commits redistributed to new times.",
                            overdue_items.len()
                        ),
                    );
                }
            }
        }
        _ => {
            // "run_immediately" (default): Do nothing, let background scheduler loop execute them.
            for (id, title, _) in &overdue_items {
                let _ = db.add_activity_event(
                    "info",
                    None,
                    Some(*id),
                    "missed_schedule_run_immediately",
                    &format!("Missed schedule for '{}' will run immediately.", title),
                    None,
                );
            }
        }
    }
}

pub fn tick_scheduler(db: &Db, locks: &ExecutionLocks, notifier: Option<Notifier<'_>>) {
    tick_scheduler_with_store(db, locks, None, notifier);
}

pub fn tick_scheduler_with_store(
    db: &Db,
    locks: &ExecutionLocks,
    store: Option<&snapshot_store::SnapshotStore>,
    notifier: Option<Notifier<'_>>,
) {
    let now = now_secs();
    let due_items = match db.get_due_items(now) {
        Ok(items) => items,
        Err(e) => {
            eprintln!("Error fetching due items: {:?}", e);
            return;
        }
    };

    if due_items.is_empty() {
        return;
    }

    let prefs = db.get_app_preferences();

    // Group due items by repository_id to serialize execution
    let mut groups: std::collections::HashMap<i64, Vec<db::DueItemInfo>> =
        std::collections::HashMap::new();
    for item in due_items {
        // Check backoff constraint if retry_count > 0
        if item.retry_count > 0 {
            let elapsed = now - item.updated_at;
            let backoff = match item.retry_count {
                1 => 30,
                2 => 120,
                _ => 300,
            };
            if elapsed < backoff {
                continue;
            }
        }
        groups.entry(item.repository_id).or_default().push(item);
    }

    let global_mode = db.get_execution_mode();
    for (_repo_id, items) in groups {
        if items.is_empty() {
            continue;
        }

        // If the first item is a PushPending retry, we execute it and stop processing for this repo this tick
        if items[0].status == "PushPending" {
            let first = &items[0];
            if db
                .has_active_delivery_job_for_item(first.id)
                .unwrap_or(false)
            {
                continue;
            }
            let repo_path = &first.repository_path;
            match execution::execute_item_with_store(db, locks, store, first.id, repo_path) {
                Ok(hash) => {
                    if prefs.notify_push {
                        if let Some(f) = notifier {
                            let short_hash = hash.get(..7).unwrap_or(hash.as_str());
                            f(
                                "GitOutbox Success",
                                &format!("Successfully pushed retry commit {}", short_hash),
                            );
                        }
                    }
                }
                Err(err) => {
                    if prefs.notify_failure {
                        if let Some(f) = notifier {
                            f("GitOutbox Error", &format!("Push retry failed: {}", err));
                        }
                    }
                }
            }
            continue;
        }

        // Loop through Scheduled items sequentially (skip items already managed by durable delivery_jobs!)
        let mut idx = 0;
        while idx < items.len() {
            let item = &items[idx];
            if item.status != "Scheduled" {
                idx += 1;
                continue;
            }
            if db
                .has_active_delivery_job_for_item(item.id)
                .unwrap_or(false)
            {
                idx += 1;
                continue;
            }
            let repo_path = &item.repository_path;
            let effective_mode = if item.execution_mode == "commit" {
                global_mode.as_str()
            } else {
                item.execution_mode.as_str()
            };

            if effective_mode == "push_at_end" {
                // Collect contiguous push_at_end items
                let mut batch_ids = Vec::new();
                for candidate in items.iter().skip(idx) {
                    let cand_mode = if candidate.execution_mode == "commit" {
                        global_mode.as_str()
                    } else {
                        candidate.execution_mode.as_str()
                    };
                    if candidate.status == "Scheduled"
                        && cand_mode == "push_at_end"
                        && !db
                            .has_active_delivery_job_for_item(candidate.id)
                            .unwrap_or(false)
                    {
                        batch_ids.push(candidate.id);
                    } else {
                        break;
                    }
                }
                if !batch_ids.is_empty() {
                    let count = batch_ids.len();
                    match execution::execute_batch_with_store(
                        db, locks, store, &batch_ids, repo_path,
                    ) {
                        Ok(committed) => {
                            if prefs.notify_commit || prefs.notify_push {
                                if let Some(f) = notifier {
                                    f(
                                        "GitOutbox Success",
                                        &format!(
                                            "Successfully committed and pushed batch of {} items",
                                            committed.len()
                                        ),
                                    );
                                }
                            }
                            idx += count;
                        }
                        Err(err) => {
                            if prefs.notify_failure {
                                if let Some(f) = notifier {
                                    f(
                                        "GitOutbox Error",
                                        &format!("Batch execution failed: {}", err),
                                    );
                                }
                            }
                            // Abort subsequent items for this repository to prevent safety issues
                            break;
                        }
                    }
                } else {
                    idx += 1;
                }
            } else {
                match execution::execute_item_with_store(db, locks, store, item.id, repo_path) {
                    Ok(hash) => {
                        let should_notify = if effective_mode == "commit_only" {
                            prefs.notify_commit
                        } else {
                            prefs.notify_commit || prefs.notify_push
                        };
                        if should_notify {
                            if let Some(f) = notifier {
                                let short_hash = hash.get(..7).unwrap_or(hash.as_str());
                                f(
                                    "GitOutbox Success",
                                    &format!(
                                        "Successfully completed scheduled commit {}",
                                        short_hash
                                    ),
                                );
                            }
                        }
                        idx += 1;
                    }
                    Err(err) => {
                        if prefs.notify_failure {
                            if let Some(f) = notifier {
                                f(
                                    "GitOutbox Error",
                                    &format!("Scheduled commit failed: {}", err),
                                );
                            }
                        }
                        // Abort subsequent items for this repository
                        break;
                    }
                }
            }
        }
    }
}

/// Atomically claim and dispatch due durable `delivery_jobs` (Phase 5F/5J).
/// Prevents simultaneous legacy dispatch and emits live typed backend events.
pub fn dispatch_due_delivery_jobs(
    db: &Db,
    locks: &ExecutionLocks,
    store: Option<&snapshot_store::SnapshotStore>,
    app: &tauri::AppHandle,
    shutting_down: bool,
) {
    let now = now_secs();
    for _ in 0..8 {
        if shutting_down {
            break;
        }
        let job = match db.claim_next_due_delivery_job(now, shutting_down) {
            Ok(Some(j)) => j,
            _ => break,
        };
        events::emit_job_updated(app, job.id, job.repository_id, &job.job_kind, "running");

        let repo = match db.get_repository(job.repository_id) {
            Ok(r) => r,
            Err(e) => {
                let msg = format!("Repository unavailable: {e}");
                let _ = db.update_delivery_job_status(
                    job.id,
                    "paused",
                    &job.commit_outcome,
                    &job.push_outcome,
                    job.target_commit_oid.as_deref(),
                    Some(&msg),
                );
                events::emit_job_updated(app, job.id, job.repository_id, &job.job_kind, "paused");
                continue;
            }
        };

        if job.job_kind == "commit" {
            let Some(item_id) = job.queue_item_id else {
                let _ = db.update_delivery_job_status(
                    job.id,
                    "paused",
                    "no",
                    "no",
                    None,
                    Some("Commit job has no linked queue item."),
                );
                continue;
            };
            match execution::execute_item_with_store(db, locks, store, item_id, &repo.path) {
                Ok(oid) => {
                    let _ = db.complete_commit_job_and_release_dependents(job.id, &oid);
                    events::emit_job_updated(app, job.id, job.repository_id, "commit", "completed");
                    events::emit_queue_changed(
                        app,
                        Some(job.repository_id),
                        Some(item_id),
                        "commit_job_completed",
                    );
                }
                Err(err) => {
                    let _ = db.update_delivery_job_status(
                        job.id,
                        "paused",
                        "no",
                        "no",
                        None,
                        Some(&err),
                    );
                    let _ = db.block_dependent_push_jobs(
                        job.id,
                        &format!("Dependency commit job #{} paused.", job.id),
                    );
                    events::emit_job_updated(app, job.id, job.repository_id, "commit", "paused");
                    events::emit_activity_appended(
                        app,
                        "error",
                        "job_failed",
                        Some(job.repository_id),
                        Some(item_id),
                        &err,
                    );
                }
            }
        } else {
            let remote = job
                .remote_name
                .clone()
                .unwrap_or_else(|| "origin".to_string());
            let Some(oid) = job.target_commit_oid.clone().filter(|s| !s.is_empty()) else {
                let _ = db.update_delivery_job_status(
                    job.id,
                    "paused",
                    &job.commit_outcome,
                    "no",
                    None,
                    Some("Push job has no approved commit OID."),
                );
                continue;
            };
            let lock = locks.get_lock(job.repository_id);
            let _guard = match lock.lock() {
                Ok(g) => g,
                Err(_) => {
                    let _ = db.update_delivery_job_status(
                        job.id,
                        "paused",
                        "yes",
                        "no",
                        Some(&oid),
                        Some("Repository lock poisoned."),
                    );
                    continue;
                }
            };
            match gitoutbox_core::push::push_explicit_commit_oid(
                std::path::Path::new(&repo.path),
                &remote,
                &job.target_branch,
                &oid,
            ) {
                gitoutbox_core::push::PushOutcome::ConfirmedSuccess { .. } => {
                    let _ = db.update_delivery_job_status(
                        job.id,
                        "completed",
                        "yes",
                        "yes",
                        Some(&oid),
                        None,
                    );
                    events::emit_job_updated(app, job.id, job.repository_id, "push", "completed");
                    events::emit_activity_appended(
                        app,
                        "info",
                        "push_succeeded",
                        Some(job.repository_id),
                        job.queue_item_id,
                        &format!("Pushed {oid} to {remote}/{}", job.target_branch),
                    );
                }
                gitoutbox_core::push::PushOutcome::ConfirmedRejection { detail, .. }
                | gitoutbox_core::push::PushOutcome::ConfirmedPreSendFailure { detail, .. } => {
                    let _ = db.update_delivery_job_status(
                        job.id,
                        "paused",
                        "yes",
                        "no",
                        Some(&oid),
                        Some(&detail),
                    );
                    events::emit_job_updated(app, job.id, job.repository_id, "push", "paused");
                    events::emit_activity_appended(
                        app,
                        "error",
                        "push_failed",
                        Some(job.repository_id),
                        job.queue_item_id,
                        &detail,
                    );
                }
                gitoutbox_core::push::PushOutcome::UnknownOutcome { detail, .. } => {
                    let _ = db.update_delivery_job_status(
                        job.id,
                        "uncertain",
                        "yes",
                        "unknown",
                        Some(&oid),
                        Some(&detail),
                    );
                    events::emit_job_updated(app, job.id, job.repository_id, "push", "uncertain");
                    events::emit_activity_appended(
                        app,
                        "warning",
                        "push_uncertain",
                        Some(job.repository_id),
                        job.queue_item_id,
                        &detail,
                    );
                }
            }
        }
    }
}

/// Managed handle to the system tray Pause/Resume menu item so IPC commands can keep its label in sync.
pub struct TrayPauseItem(pub tauri::menu::MenuItem<tauri::Wry>);

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // Machine-readable build identity probe used by QA launchers/harnesses.
    // Exits immediately before initializing Tauri, WebView2, SQLite, or storage.
    // Optional second argument writes JSON to a file so Windows GUI-subsystem
    // release binaries work reliably under PowerShell and Node callers.
    if std::env::args().nth(1).as_deref() == Some("--gitoutbox-build-info") {
        let json = sandbox::build_info_json();
        if let Some(out_path) = std::env::args().nth(2) {
            let dest =
                match sandbox::validate_build_info_output_path(std::path::Path::new(&out_path)) {
                    Ok(p) => p,
                    Err(err) => {
                        eprintln!("[GitOutbox] Invalid build-info output path: {err}");
                        std::process::exit(3);
                    }
                };
            if let Err(err) = std::fs::write(&dest, format!("{json}\n")) {
                eprintln!("[GitOutbox] Failed writing build info: {err}");
                std::process::exit(3);
            }
        } else {
            println!("{json}");
        }
        return;
    }

    let context = tauri::generate_context!();
    let app_id = context.config().identifier.clone();

    // Phase 7B / 8D: validate compile-gated test sandbox BEFORE initializing plugins,
    // WebView2 user-data storage, or single-instance coordination. Fails closed!
    let prod_hint = sandbox::app_data_dir_hint(&app_id);
    let pre_sandbox = match sandbox::active_sandbox_dir(prod_hint.as_deref()) {
        Ok(dir) => dir,
        Err(err) => {
            eprintln!("[GitOutbox] Sandbox validation failed: {err}");
            std::process::exit(2);
        }
    };
    let _sandbox_lock = if let Some(ref sdir) = pre_sandbox {
        let webview_dir = sdir.join("webview");
        let _ = std::fs::create_dir_all(&webview_dir);
        #[cfg(target_os = "windows")]
        std::env::set_var("WEBVIEW2_USER_DATA_FOLDER", &webview_dir);
        match sandbox::acquire_sandbox_lock(sdir) {
            Ok(f) => Some(f),
            Err(err) => {
                eprintln!("[GitOutbox] Sandbox lock failed: {err}");
                std::process::exit(2);
            }
        }
    } else {
        None
    };

    let mut builder = tauri::Builder::default();
    if pre_sandbox.is_none() {
        builder = builder.plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.unminimize();
                let _ = window.show();
                let _ = window.set_focus();
            }
        }));
    }

    builder
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_notification::init())
        .setup(|app| {
            let dir = sandbox::resolve_app_data_dir(app.handle())
                .map_err(|e| std::io::Error::other(e.to_string()))?;
            let in_sandbox = sandbox::is_sandbox_active();
            if in_sandbox {
                if let Some(win) = app.get_webview_window("main") {
                    let _ = win.set_title("GitOutbox [Test sandbox]");
                }
            }
            std::fs::create_dir_all(&dir)?;
            logging::init_global_logger(&dir);
            logging::log_info(
                "startup",
                if in_sandbox {
                    "GitOutbox backend initializing (TEST SANDBOX MODE)"
                } else {
                    "GitOutbox backend initializing"
                },
            );
            let db = Db::open(&dir.join("gitoutbox.db"))?;
            let initial_paused = db.get_scheduler_paused();
            let scheduler_state = SchedulerState::new(initial_paused);
            commands::SCHEDULER_PAUSED.store(initial_paused, std::sync::atomic::Ordering::Relaxed);

            // Phase 5E crash recovery & Phase 5F dependency release BEFORE normal job dispatch.
            for note in execution::reconcile_incomplete_attempts(&db) {
                logging::log_info("recovery", &note);
            }
            if let Ok(released) = db.reconcile_released_dependencies() {
                if released > 0 {
                    logging::log_info("recovery", &format!("Released {released} dependent push job(s)"));
                }
            }

            // Reconcile each stale legacy item against its own persisted repository.
            if let Ok(reconciled) = db.reconcile_all_on_startup() {
                for (item_id, new_status) in &reconciled {
                    let _ = db.add_activity_event(
                        "info", None, Some(*item_id),
                        "reconciliation_completed",
                        &format!("Reconciled item {item_id}: → {new_status}"),
                        None,
                    );
                }
            }

            // Run missed schedule policy reconciliation on startup
            let app_handle = app.handle().clone();
            let app_handle_clone = app_handle.clone();
            let notifier = move |title: &str, body: &str| {
                let _ = app_handle_clone.notification()
                    .builder()
                    .title(title)
                    .body(body)
                    .show();
            };
            handle_missed_schedules(&db, Some(&notifier));

            // System tray icon setup with Open, Pause/Resume, Quit
            let open_i = MenuItemBuilder::with_id("open", "Open GitOutbox").build(app)?;
            let pause_i = MenuItemBuilder::with_id(
                "pause",
                if initial_paused { "Resume Scheduler" } else { "Pause Scheduler" },
            )
            .build(app)?;
            app.manage(TrayPauseItem(pause_i.clone()));
            let quit_i = MenuItemBuilder::with_id("quit", "Quit").build(app)?;
            let menu = MenuBuilder::new(app)
                .items(&[&open_i, &pause_i, &quit_i])
                .build()?;

            let mut tray_builder = TrayIconBuilder::new()
                .menu(&menu)
                .tooltip("GitOutbox — prepare work now, ship it on your schedule.")
                .show_menu_on_left_click(false)
                .on_tray_icon_event(|tray, event| {
                    if let TrayIconEvent::Click {
                        button: MouseButton::Left,
                        button_state: MouseButtonState::Up,
                        ..
                    } = event
                    {
                        let app = tray.app_handle();
                        if let Some(window) = app.get_webview_window("main") {
                            let _ = window.unminimize();
                            let _ = window.show();
                            let _ = window.set_focus();
                        }
                    }
                });
            if let Some(icon) = app.default_window_icon() {
                tray_builder = tray_builder.icon(icon.clone());
            }
            let _tray = tray_builder.build(app)?;

            app.on_menu_event(move |app, event| match event.id().as_ref() {
                "open" | "show" => {
                    if let Some(window) = app.get_webview_window("main") {
                        let _ = window.unminimize();
                        let _ = window.show();
                        let _ = window.set_focus();
                    }
                }
                "pause" => {
                    use std::sync::atomic::Ordering;
                    let current = commands::SCHEDULER_PAUSED.load(Ordering::Relaxed);
                    let new_state = !current;
                    commands::SCHEDULER_PAUSED.store(new_state, Ordering::Relaxed);
                    let _ = app.state::<Db>().set_scheduler_paused(new_state);
                    let _ = pause_i.set_text(if new_state { "Resume Scheduler" } else { "Pause Scheduler" });
                    let _ = app.notification()
                        .builder()
                        .title(if new_state { "Scheduler Paused" } else { "Scheduler Resumed" })
                        .body(if new_state { "Automated commit execution is paused." } else { "Automated commit execution resumed." })
                        .show();
                }
                "quit" => {
                    let db = app.state::<Db>();
                    let sched = app.state::<SchedulerState>();
                    let (job_sched, job_run, job_push, job_uncertain) =
                        db.delivery_job_shutdown_counts().unwrap_or((0, 0, 0, 0));
                    let uncertain_att = db.count_uncertain_attempts().unwrap_or(0);
                    let legacy_active: i64 = db
                        .count_items_by_status("Scheduled")
                        .unwrap_or(0)
                        + db.count_items_by_status("Running").unwrap_or(0)
                        + db.count_items_by_status("PushPending").unwrap_or(0);
                    let has_active = legacy_active > 0
                        || job_sched > 0
                        || job_run > 0
                        || job_push > 0
                        || job_uncertain > 0
                        || uncertain_att > 0;

                    if has_active {
                        let summary = format!(
                            "Active local delivery state:\n• Scheduled: {}\n• Running: {}\n• Push pending: {}\n• Uncertain: {}\n\nExiting GitOutbox completely prevents future local scheduled execution while the app is closed. Any active Git write will finish safely before exit.",
                            job_sched.max(db.count_items_by_status("Scheduled").unwrap_or(0)),
                            job_run + db.count_items_by_status("Running").unwrap_or(0),
                            job_push.max(db.count_items_by_status("PushPending").unwrap_or(0)),
                            job_uncertain + uncertain_att,
                        );
                        let confirm = app.dialog()
                            .message(summary)
                            .title("Quit GitOutbox?")
                            .buttons(tauri_plugin_dialog::MessageDialogButtons::OkCancel)
                            .blocking_show();
                        if confirm {
                            sched.request_shutdown();
                            events::emit_scheduler_state(app, sched.is_paused(), true, Some("Shutting down gracefully"));
                            logging::flush_global_logger();
                            app.exit(0);
                        }
                    } else {
                        sched.request_shutdown();
                        logging::flush_global_logger();
                        app.exit(0);
                    }
                }
                _ => {}
            });

            let db_clone = db.clone();
            let locks = ExecutionLocks::new();
            let locks_clone = locks.clone();
            let prefs = db.get_app_preferences();
            let start_minimized = prefs.start_minimized;
            CLOSE_TO_TRAY.store(prefs.close_to_tray, std::sync::atomic::Ordering::Relaxed);
            MINIMIZE_TO_TRAY.store(prefs.minimize_to_tray, std::sync::atomic::Ordering::Relaxed);

            let sched_clone = scheduler_state.clone();
            app.manage(db);
            app.manage(locks);
            app.manage(scheduler_state);

            if start_minimized {
                if let Some(window) = app.get_webview_window("main") {
                    let _ = window.hide();
                }
            }

            // Spawn the background scheduler loop (drift detection + recurrence materialization + shutdown guard).
            let app_handle_clone2 = app_handle.clone();
            tauri::async_runtime::spawn(async move {
                let mut drift_monitor = scheduler_runtime::ClockDriftMonitor::new();
                loop {
                    tokio::time::sleep(std::time::Duration::from_secs(5)).await;
                    if sched_clone.is_shutting_down() {
                        logging::log_info("scheduler", "Shutdown requested; stopping background ticker");
                        break;
                    }
                    let drift = drift_monitor.check_and_advance();
                    match drift {
                        scheduler_runtime::DriftEvent::ClockJumpForward { jump_secs } => {
                            let msg = format!("System clock jumped forward by {jump_secs}s (>5 min). Re-evaluating schedules.");
                            logging::log_warn("clock", &msg);
                            let _ = db_clone.add_activity_event("warning", None, None, "clock_jump_forward", &msg, None);
                            events::emit_scheduler_state(&app_handle_clone2, sched_clone.is_paused(), false, Some(&msg));
                            handle_missed_schedules(&db_clone, None);
                        }
                        scheduler_runtime::DriftEvent::ClockJumpBackward { jump_secs } => {
                            let msg = format!("System clock rolled back by {}s (>5 min). Preventing duplicate catch-up.", jump_secs.abs());
                            logging::log_warn("clock", &msg);
                            let _ = db_clone.add_activity_event("warning", None, None, "clock_jump_backward", &msg, None);
                            events::emit_scheduler_state(&app_handle_clone2, sched_clone.is_paused(), false, Some(&msg));
                        }
                        scheduler_runtime::DriftEvent::SleepWakeDetected { gap_secs } => {
                            let msg = format!("System sleep/wake detected (gap: {gap_secs}s). Applying missed-schedule policy.");
                            logging::log_info("clock", &msg);
                            let _ = db_clone.add_activity_event("info", None, None, "sleep_wake_detected", &msg, None);
                            events::emit_scheduler_state(&app_handle_clone2, sched_clone.is_paused(), false, Some(&msg));
                            handle_missed_schedules(&db_clone, None);
                        }
                        scheduler_runtime::DriftEvent::None => {}
                    }
                    if !sched_clone.is_paused() && sched_clone.enter_job() {
                        let db_tick = db_clone.clone();
                        let locks_tick = locks_clone.clone();
                        let app_tick = app_handle_clone2.clone();
                        let sched_tick = sched_clone.clone();
                        let _ = tauri::async_runtime::spawn_blocking(move || {
                            let _ = scheduler_runtime::materialize_due_recurrences(&db_tick, now_secs());
                            let snap_store = sandbox::resolve_app_data_dir(&app_tick)
                                .ok()
                                .map(|d| snapshot_store::SnapshotStore::new(&d));
                            dispatch_due_delivery_jobs(
                                &db_tick,
                                &locks_tick,
                                snap_store.as_ref(),
                                &app_tick,
                                sched_tick.is_shutting_down(),
                            );
                            let loop_notifier = move |title: &str, body: &str| {
                                let _ = app_tick.notification()
                                    .builder()
                                    .title(title)
                                    .body(body)
                                    .show();
                            };
                            tick_scheduler_with_store(
                                &db_tick,
                                &locks_tick,
                                snap_store.as_ref(),
                                Some(&loop_notifier),
                            );
                            sched_tick.leave_job();
                        }).await;
                    }
                }
            });

            Ok(())
        })
        .on_window_event(|window, event| match event {
            tauri::WindowEvent::CloseRequested { api, .. } => {
                if CLOSE_TO_TRAY.load(std::sync::atomic::Ordering::Relaxed) {
                    api.prevent_close();
                    let _ = window.hide();
                }
            }
            tauri::WindowEvent::Resized(_)
                if MINIMIZE_TO_TRAY.load(std::sync::atomic::Ordering::Relaxed)
                    && window.is_minimized().unwrap_or(false) =>
            {
                let _ = window.hide();
            }
            _ => {}
        })
        .invoke_handler(tauri::generate_handler![
            commands::git_check,
            commands::inspect_repository,
            commands::inspect_file_diff,
            commands::get_status,
            commands::add_repository,
            commands::list_repositories,
            commands::remove_repository,
            commands::get_repository_removal_impact,
            commands::count_draft_items,
            commands::list_templates,
            commands::create_template,
            commands::update_template,
            commands::duplicate_template,
            commands::delete_template,
            commands::create_queue_item,
            commands::batch_create_queue_items,
            commands::get_queue_item,
            commands::list_queue_items,
            commands::list_assigned_files,
            commands::check_file_conflicts,
            commands::update_queue_item,
            commands::update_queue_item_full,
            commands::remove_queue_item,
            commands::open_in_explorer,
            commands::schedule_items,
            commands::unschedule_items,
            commands::list_scheduled_items,
            commands::list_all_scheduled_items,
            commands::execute_item,
            commands::execute_batch,
            commands::reschedule_item,
            commands::capture_fingerprints,
            commands::list_activity_events,
            commands::get_execution_mode,
            commands::set_execution_mode,
            commands::get_missed_schedule_policy,
            commands::set_missed_schedule_policy,
            commands::compute_schedule,
            commands::count_scheduled_items,
            commands::retry_paused_items,
            commands::get_scheduler_paused,
            commands::set_scheduler_paused,
            commands::open_app_data_dir,
            commands::open_external_url,
            commands::check_for_updates,
            commands::get_app_preferences,
            commands::set_app_preferences,
            commands::create_draft_snapshot,
            commands::get_snapshot_status,
            commands::compare_snapshot_to_worktree,
            commands::diff_snapshot_file,
            commands::revise_draft_snapshot,
            commands::get_snapshot_storage_usage,
            commands::gc_snapshots,
            commands::get_execution_attempts,
            commands::resolve_uncertain_attempt,
            commands::list_remotes,
            commands::list_local_commits,
            commands::inspect_outgoing_commits,
            commands::schedule_commit_job,
            commands::schedule_push_job,
            commands::schedule_commit_and_push_independent,
            commands::schedule_batch_commit_and_push_at_end,
            commands::execute_push_existing_now,
            commands::check_remote_for_item,
            commands::list_repo_branches,
            commands::schedule_existing_commit_push,
            commands::list_delivery_jobs,
            commands::cancel_delivery_job,
            commands::reschedule_delivery_job,
            commands::bulk_reschedule_deliveries,
            commands::check_remote_delivery_job,
            commands::retry_push_delivery_job,
            commands::create_recurring_rule,
            commands::update_recurring_rule,
            commands::list_recurring_rules,
            commands::toggle_recurring_rule,
            commands::delete_recurring_rule,
            commands::preview_recurring_occurrences,
            commands::preview_recurring_draft,
            commands::set_recurring_rule_drafts,
            commands::list_recurring_rule_drafts,
            commands::get_diagnostics_summary,
            commands::export_diagnostics_bundle,
            commands::get_log_directory,
            commands::open_log_directory,
            commands::get_shutdown_status,
            commands::confirm_graceful_shutdown,
        ])

        .run(context)
        .expect("error while running GitOutbox");
}

#[cfg(test)]
mod lock_tests {
    use super::ExecutionLocks;
    use std::sync::mpsc;
    use std::thread;

    #[test]
    fn same_repository_lock_serializes_mutation_boundary() {
        let locks = ExecutionLocks::new();
        let first = locks.get_lock(1);
        let guard = first.lock().unwrap();
        let second = locks.get_lock(1);
        let (tx, rx) = mpsc::channel();
        let handle = thread::spawn(move || {
            let _guard = second.lock().unwrap();
            tx.send(()).unwrap();
        });
        assert!(rx
            .recv_timeout(std::time::Duration::from_millis(50))
            .is_err());
        drop(guard);
        assert!(rx.recv_timeout(std::time::Duration::from_secs(1)).is_ok());
        handle.join().unwrap();
    }

    #[test]
    fn different_repository_locks_do_not_block_each_other() {
        let locks = ExecutionLocks::new();
        let first = locks.get_lock(1);
        let _guard = first.lock().unwrap();
        let second = locks.get_lock(2);
        assert!(second.try_lock().is_ok());
    }
}
