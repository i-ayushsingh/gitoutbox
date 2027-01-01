// Typed wrappers over the Rust IPC commands (src-tauri/src/commands.rs).
// React never runs Git directly — it only invokes these commands.
import { invoke } from "@tauri-apps/api/core";

export type ChangeType = "untracked" | "modified" | "deleted" | "renamed";

export interface Change {
  path: string;
  filename: string;
  directory: string;
  original_path: string | null;
  change_type: ChangeType;
  staged: boolean;
}

export type DiffStatus = "ok" | "binary" | "oversized" | "unsupported" | "missing" | "error";

export type DiffCompareSource = "worktree_vs_index" | "index_vs_head" | "worktree_vs_head";

export interface DiffLine {
  kind: "context" | "add" | "remove";
  old_line: number | null;
  new_line: number | null;
  content: string;
  no_newline: boolean;
}

export interface DiffHunk {
  header: string;
  old_start: number;
  old_lines: number;
  new_start: number;
  new_lines: number;
  lines: DiffLine[];
}

export interface FileDiff {
  status: DiffStatus;
  path: string;
  original_path: string | null;
  change_type: ChangeType | null;
  comparison_source: string;
  staged: boolean;
  additions: number;
  deletions: number;
  truncated: boolean;
  is_empty_file: boolean;
  line_ending: string;
  message: string | null;
  hunks: DiffHunk[];
}

export interface GitCheck {
  installed: boolean;
  version: string | null;
  git_path: string | null;
  user_name: string | null;
  user_email: string | null;
  default_branch: string | null;
}

export interface RepoStatus {
  path: string;
  current_branch: string | null;
  operation_in_progress: string | null;
  changes: Change[];
}

export interface Repository {
  id: number;
  path: string;
  name: string;
  created_at: number;
}

export interface QueueItemFile {
  path: string;
  original_path: string | null;
  change_type: ChangeType;
}

export interface QueueItem {
  id: number;
  queue_id: number;
  repository_id: number;
  title: string;
  commit_message: string;
  target_branch: string;
  execution_mode: string;
  status: string;
  scheduled_time: number | null;
  commit_hash: string | null;
  last_error: string | null;
  files: QueueItemFile[];
  updated_at: number;
}

export interface Template {
  name: string;
  template: string;
}

export interface AddRepositoryResult {
  repository: Repository;
  already_exists: boolean;
}

export interface AssignedFile {
  path: string;
  item_id: number;
  commit_message: string;
}

export interface BatchItem {
  title: string;
  commit_message: string;
  files: QueueItemFile[];
}

export interface BatchResult {
  created_ids: number[];
  count: number;
}

export interface FileConflict {
  path: string;
  existing_item_id: number;
  existing_message: string;
}

export interface ScheduleAssignment {
  item_id: number;
  scheduled_time: number;
}

export interface ActivityEvent {
  id: number;
  ts: number;
  level: string;
  repository_id: number | null;
  queue_item_id: number | null;
  event_type: string;
  message: string;
  metadata: string | null;
  commit_message: string | null;
  commit_hash: string | null;
}

export interface AppPreferences {
  autostart: boolean;
  start_minimized: boolean;
  close_to_tray: boolean;
  minimize_to_tray: boolean;
  notify_commit: boolean;
  notify_push: boolean;
  notify_failure: boolean;
  notify_missed: boolean;
  notify_update: boolean;
}

export const api = {
  gitCheck: () => invoke<GitCheck>("git_check"),
  inspectRepository: (path: string) => invoke<RepoStatus>("inspect_repository", { path }),
  inspectFileDiff: (repository_id: number, path: string, compare_source?: DiffCompareSource) =>
    invoke<FileDiff>("inspect_file_diff", { repository_id, path, compare_source }),
  getStatus: (path: string) => invoke<Change[]>("get_status", { path }),
  addRepository: (path: string) => invoke<AddRepositoryResult>("add_repository", { path }),
  listRepositories: () => invoke<Repository[]>("list_repositories"),
  removeRepository: (id: number) => invoke<void>("remove_repository", { id }),
  countDraftItems: (repository_id: number) =>
    invoke<number>("count_draft_items", { repository_id }),

  listTemplates: () => invoke<Template[]>("list_templates"),
  createTemplate: (name: string, template: string) =>
    invoke<void>("create_template", { name, template }),
  updateTemplate: (name: string, template: string) =>
    invoke<void>("update_template", { name, template }),
  duplicateTemplate: (source_name: string) => invoke<string>("duplicate_template", { source_name }),
  deleteTemplate: (name: string) => invoke<void>("delete_template", { name }),

  createQueueItem: (args: {
    repository_id: number;
    target_branch: string;
    files: QueueItemFile[];
    title: string;
    commit_message: string;
  }) => invoke<number>("create_queue_item", args),

  batchCreateQueueItems: (repository_id: number, target_branch: string, items: BatchItem[]) =>
    invoke<BatchResult>("batch_create_queue_items", {
      repository_id,
      target_branch,
      items,
    }),

  getQueueItem: (id: number) => invoke<QueueItem>("get_queue_item", { id }),

  listQueueItems: (repository_id: number) =>
    invoke<QueueItem[]>("list_queue_items", { repository_id }),

  listAssignedFiles: (repository_id: number) =>
    invoke<AssignedFile[]>("list_assigned_files", { repository_id }),

  checkFileConflicts: (repository_id: number, paths: string[]) =>
    invoke<FileConflict[]>("check_file_conflicts", { repository_id, paths }),

  updateQueueItem: (id: number, title: string, commit_message: string) =>
    invoke<void>("update_queue_item", { id, title, commit_message }),

  updateQueueItemFull: (
    id: number,
    commit_message: string,
    target_branch: string,
    files: QueueItemFile[],
    confirm_refingerprint?: boolean,
  ) =>
    invoke<void>("update_queue_item_full", {
      id,
      commit_message,
      target_branch,
      files,
      confirm_refingerprint,
    }),

  removeQueueItem: (id: number) => invoke<void>("remove_queue_item", { id }),

  openInExplorer: (path: string) => invoke<void>("open_in_explorer", { path }),

  scheduleItems: (repository_id: number, assignments: ScheduleAssignment[], repo_path: string) =>
    invoke<void>("schedule_items", { repository_id, assignments, repo_path }),

  unscheduleItems: (item_ids: number[]) => invoke<void>("unschedule_items", { item_ids }),

  listScheduledItems: (repository_id: number, from_time: number, to_time: number) =>
    invoke<QueueItem[]>("list_scheduled_items", { repository_id, from_time, to_time }),

  listAllScheduledItems: (from_time?: number, to_time?: number) =>
    invoke<QueueItem[]>("list_all_scheduled_items", { from_time, to_time }),

  executeItem: (item_id: number, repository_path: string) =>
    invoke<string>("execute_item", { item_id, repository_path }),

  executeBatch: (item_ids: number[], repository_path: string) =>
    invoke<[number, string][]>("execute_batch", { item_ids, repository_path }),

  rescheduleItem: (item_id: number, new_time: number) =>
    invoke<void>("reschedule_item", { item_id, new_time }),

  retryPausedItems: (item_ids: number[], repository_path: string) =>
    invoke<void>("retry_paused_items", { item_ids, repository_path }),

  captureFingerprints: (item_id: number, repository_path: string) =>
    invoke<void>("capture_fingerprints", { item_id, repository_path }),

  listActivityEvents: (limit?: number) =>
    invoke<ActivityEvent[]>("list_activity_events", { limit }),

  getExecutionMode: () => invoke<string>("get_execution_mode"),

  setExecutionMode: (mode: string) => invoke<void>("set_execution_mode", { mode }),

  getMissedSchedulePolicy: () => invoke<string>("get_missed_schedule_policy"),

  setMissedSchedulePolicy: (policy: string) =>
    invoke<void>("set_missed_schedule_policy", { policy }),

  computeSchedule: (input: {
    mode: string;
    distribution: string;
    item_count: number;
    exact_times: number[];
    window_start: number;
    window_end: number;
    interval_start: number;
    interval_seconds: number;
    days: {
      day_start: number;
      window_start_offset: number;
      window_end_offset: number;
      item_count: number;
    }[];
    min_gap_seconds: number;
    seed: number | null;
  }) => invoke<{ item_index: number; scheduled_time: number }[]>("compute_schedule", { input }),

  countScheduledItems: (repository_id: number) =>
    invoke<number>("count_scheduled_items", { repository_id }),

  getSchedulerPaused: () => invoke<boolean>("get_scheduler_paused"),

  setSchedulerPaused: (paused: boolean) => invoke<boolean>("set_scheduler_paused", { paused }),

  getAppPreferences: () => invoke<AppPreferences>("get_app_preferences"),

  setAppPreferences: (prefs: AppPreferences) => invoke<void>("set_app_preferences", { prefs }),

  openAppDataDir: () => invoke<void>("open_app_data_dir"),

  openExternalUrl: (url: string) => invoke<void>("open_external_url", { url }),
  checkForUpdates: () => invoke<UpdateCheckResult>("check_for_updates"),

  createDraftSnapshot: (item_id: number) =>
    invoke<DraftSnapshot>("create_draft_snapshot", { item_id }),

  getSnapshotStatus: (item_id: number) =>
    invoke<SnapshotStatus>("get_snapshot_status", { item_id }),

  compareSnapshotToWorktree: (item_id: number) =>
    invoke<SnapshotComparison>("compare_snapshot_to_worktree", { item_id }),

  reviseDraftSnapshot: (item_id: number) =>
    invoke<DraftSnapshot>("revise_draft_snapshot", { item_id }),

  getSnapshotStorageUsage: () => invoke<SnapshotStorageUsage>("get_snapshot_storage_usage"),

  gcSnapshots: () => invoke<SnapshotGcResult>("gc_snapshots"),

  diffSnapshotFile: (item_id: number, file_path: string) =>
    invoke<FileDiff>("diff_snapshot_file", { item_id, file_path }),

  getExecutionAttempts: (queue_item_id?: number, repository_id?: number, limit?: number) =>
    invoke<ExecutionAttempt[]>("get_execution_attempts", { queue_item_id, repository_id, limit }),

  resolveUncertainAttempt: (
    attempt_id: number,
    resolution: string,
    commit_hash?: string,
    manual_override?: boolean,
    manual_override_reason?: string,
  ) =>
    invoke<void>("resolve_uncertain_attempt", {
      attempt_id,
      resolution,
      commit_hash,
      manual_override,
      manual_override_reason,
    }),

  listRemotes: (repository_id: number) => invoke<RemoteInfo[]>("list_remotes", { repository_id }),

  listLocalCommits: (repository_id: number, branch?: string, limit?: number) =>
    invoke<LocalCommit[]>("list_local_commits", { repository_id, branch, limit }),

  inspectOutgoingCommits: (
    repository_id: number,
    remote_name: string,
    target_branch: string,
    target_commit_oid: string,
  ) =>
    invoke<OutgoingCommits>("inspect_outgoing_commits", {
      repository_id,
      remote_name,
      target_branch,
      target_commit_oid,
    }),

  scheduleCommitJob: (
    repository_id: number,
    queue_item_id: number,
    target_branch: string,
    scheduled_time: number | null,
  ) =>
    invoke<DeliveryJob>("schedule_commit_job", {
      repository_id,
      queue_item_id,
      target_branch,
      scheduled_time,
    }),

  schedulePushJob: (args: {
    repository_id: number;
    queue_item_id?: number | null;
    depends_on_job_id?: number | null;
    target_branch: string;
    remote_name: string;
    target_commit_oid?: string | null;
    scheduled_time?: number | null;
  }) => invoke<DeliveryJob>("schedule_push_job", args),

  scheduleCommitAndPushIndependent: (args: {
    repository_id: number;
    queue_item_id: number;
    target_branch: string;
    remote_name: string;
    commit_time: number | null;
    push_time: number | null;
  }) => invoke<[DeliveryJob, DeliveryJob]>("schedule_commit_and_push_independent", args),

  scheduleExistingCommitPush: (args: {
    repository_id: number;
    target_branch: string;
    remote_name: string;
    commit_oid: string;
    scheduled_time: number | null;
  }) => invoke<DeliveryJob>("schedule_existing_commit_push", args),

  listDeliveryJobs: (repository_id?: number, status?: string) =>
    invoke<DeliveryJob[]>("list_delivery_jobs", { repository_id, status }),

  cancelDeliveryJob: (job_id: number) => invoke<void>("cancel_delivery_job", { job_id }),

  rescheduleDeliveryJob: (job_id: number, new_time: number) =>
    invoke<void>("reschedule_delivery_job", { job_id, new_time }),

  bulkRescheduleDeliveries: (
    item_assignments: { id: number; scheduled_time: number }[],
    job_assignments: { id: number; scheduled_time: number }[],
  ) =>
    invoke<BulkRescheduleResult>("bulk_reschedule_deliveries", {
      item_assignments,
      job_assignments,
    }),

  checkRemoteDeliveryJob: (job_id: number) =>
    invoke<RemoteCheckResult>("check_remote_delivery_job", { job_id }),

  retryPushDeliveryJob: (job_id: number) =>
    invoke<PushAttemptResult>("retry_push_delivery_job", { job_id }),

  createRecurringRule: (input: RecurringRuleInput) =>
    invoke<RecurringRuleWithMeta>("create_recurring_rule", { input }),

  updateRecurringRule: (rule_id: number, input: RecurringRuleInput) =>
    invoke<RecurringRuleWithMeta>("update_recurring_rule", { rule_id, input }),

  listRecurringRules: (repository_id?: number) =>
    invoke<RecurringRuleWithMeta[]>("list_recurring_rules", { repository_id }),

  toggleRecurringRule: (rule_id: number, paused: boolean) =>
    invoke<void>("toggle_recurring_rule", { rule_id, paused }),

  deleteRecurringRule: (rule_id: number) => invoke<void>("delete_recurring_rule", { rule_id }),

  previewRecurringOccurrences: (rule_id: number, count?: number) =>
    invoke<ResolvedOccurrence[]>("preview_recurring_occurrences", { rule_id, count }),

  previewRecurringDraft: (input: RecurringRuleInput, count?: number) =>
    invoke<ResolvedOccurrence[]>("preview_recurring_draft", { input, count }),

  scheduleBatchCommitAndPushAtEnd: (args: {
    repository_id: number;
    items: { queue_item_id: number; target_branch: string; scheduled_time: number | null }[];
    remote_name: string;
    push_time: number | null;
  }) => invoke<[DeliveryJob[], DeliveryJob]>("schedule_batch_commit_and_push_at_end", args),

  executePushExistingNow: (args: {
    repository_id: number;
    target_branch: string;
    remote_name: string;
    commit_oid: string;
  }) => invoke<PushAttemptResult>("execute_push_existing_now", args),

  listRepoBranches: (repository_id: number) =>
    invoke<string[]>("list_repo_branches", { repository_id }),

  getRepositoryRemovalImpact: (id: number) =>
    invoke<RepositoryRemovalImpact>("get_repository_removal_impact", { id }),

  checkRemoteForItem: (item_id: number, remote_name?: string) =>
    invoke<RemoteCheckResult>("check_remote_for_item", { item_id, remote_name }),

  setRecurringRuleDrafts: (
    rule_id: number,
    consumption_mode: "fifo" | "selected",
    draft_ids: number[],
  ) => invoke<void>("set_recurring_rule_drafts", { rule_id, consumption_mode, draft_ids }),

  listRecurringRuleDrafts: (rule_id: number) =>
    invoke<number[]>("list_recurring_rule_drafts", { rule_id }),

  getDiagnosticsSummary: () => invoke<DiagnosticsBundle>("get_diagnostics_summary"),

  exportDiagnosticsBundle: (output_path?: string) =>
    invoke<string>("export_diagnostics_bundle", { output_path }),

  getLogDirectory: () => invoke<string>("get_log_directory"),

  openLogDirectory: () => invoke<void>("open_log_directory"),

  getShutdownStatus: () => invoke<ShutdownStatus>("get_shutdown_status"),

  confirmGracefulShutdown: () => invoke<void>("confirm_graceful_shutdown"),
};

export type SnapshotState =
  "no_snapshot" | "captured" | "working_tree_changed" | "unavailable" | "corrupted" | "unsupported";

export interface DraftSnapshot {
  id: number;
  queue_item_id: number;
  repository_id: number;
  revision: number;
  target_branch: string;
  base_head: string | null;
  file_count: number;
  total_bytes: number;
  status: string;
  created_at: number;
}

export interface DraftSnapshotFile {
  id: number;
  snapshot_id: number;
  path: string;
  original_path: string | null;
  change_type: string;
  file_mode: string;
  sha256: string | null;
  byte_size: number;
}

export interface SnapshotStatus {
  state: SnapshotState;
  message: string | null;
  snapshot: DraftSnapshot | null;
  files: DraftSnapshotFile[];
}

export interface SnapshotFileComparison {
  path: string;
  original_path: string | null;
  change_type: string;
  file_mode: string;
  snapshot_sha256: string | null;
  current_sha256: string | null;
  state: string;
  byte_size: number;
}

export interface SnapshotComparison {
  state: SnapshotState;
  snapshot: DraftSnapshot;
  files: SnapshotFileComparison[];
}

export interface SnapshotStorageUsage {
  total_bytes: number;
  unique_blob_count: number;
  referenced_blob_count: number;
  orphan_blob_count: number;
  orphan_bytes: number;
  warn_limit_bytes: number;
  hard_limit_bytes: number;
  max_file_bytes: number;
  warning_reached: boolean;
  limit_reached: boolean;
}

export interface SnapshotGcResult {
  deleted_blobs: number;
  freed_bytes: number;
  removed_temp_files: number;
  storage: SnapshotStorageUsage;
}

export interface AppErrorEnvelope {
  code: string;
  message: string;
  commit_created: "yes" | "no" | "unknown";
  pushed: "yes" | "no" | "unknown";
  safe_next_step: string;
}

export interface BulkRescheduleSkipped {
  id: number;
  kind: "item" | "job";
  reason: string;
}

export interface BulkRescheduleResult {
  updated_items: number[];
  updated_jobs: number[];
  skipped: BulkRescheduleSkipped[];
}

export function isAppErrorEnvelope(err: unknown): err is AppErrorEnvelope {
  return Boolean(
    err &&
      typeof err === "object" &&
      "code" in err &&
      "message" in err &&
      "commit_created" in err &&
      "pushed" in err &&
      "safe_next_step" in err,
  );
}

export function parseAppError(err: unknown): AppErrorEnvelope {
  if (isAppErrorEnvelope(err)) {
    return err;
  }
  if (err && typeof err === "object" && "code" in err && "message" in err) {
    const e = err as Partial<AppErrorEnvelope>;
    return {
      code: String(e.code ?? "UNKNOWN_ERROR"),
      message: String(e.message ?? "Operation failed."),
      commit_created:
        e.commit_created === "yes" || e.commit_created === "no" ? e.commit_created : "unknown",
      pushed: e.pushed === "yes" || e.pushed === "no" ? e.pushed : "unknown",
      safe_next_step: String(e.safe_next_step ?? "Review repository state before retrying."),
    };
  }
  // Safe fallback for unexpected transport or platform-level errors only.
  return {
    code: "TRANSPORT_ERROR",
    message: typeof err === "string" && err.trim() ? err : "Unexpected operation failure.",
    commit_created: "unknown",
    pushed: "unknown",
    safe_next_step: "Inspect repository state and retry when safe.",
  };
}

export function formatAppError(err: unknown): string {
  const e = parseAppError(err);
  return `[${e.code}] ${e.message} (Commit: ${e.commit_created}, Pushed: ${e.pushed}) ${e.safe_next_step}`;
}

export interface ExecutionAttempt {
  id: number;
  idempotency_key: string;
  queue_item_id: number | null;
  delivery_job_id: number | null;
  repository_id: number;
  target_branch: string;
  snapshot_id: number | null;
  snapshot_revision: number | null;
  expected_parent_head: string | null;
  expected_commit_tree: string | null;
  pre_commit_head: string | null;
  post_commit_head: string | null;
  phase: string;
  commit_outcome: string;
  push_outcome: string;
  error_code: string | null;
  sanitized_error: string | null;
  recovery_hint: string | null;
  resolution_source?: string | null;
  created_at: number;
  updated_at: number;
}

export interface RemoteInfo {
  name: string;
  sanitized_url: string;
}

export interface LocalCommit {
  oid: string;
  short_oid: string;
  author: string;
  subject: string;
  committed_at: number;
}

export interface OutgoingCommits {
  remote_name: string;
  target_branch: string;
  target_commit_oid: string;
  remote_tip_oid: string | null;
  commits: LocalCommit[];
  earlier_commits_included: boolean;
  note: string | null;
}

export interface DeliveryJob {
  id: number;
  idempotency_key: string;
  job_kind: "commit" | "push";
  repository_id: number;
  queue_item_id: number | null;
  depends_on_job_id: number | null;
  target_branch: string;
  remote_name: string | null;
  remote_url_sanitized: string | null;
  target_commit_oid: string | null;
  status: string;
  scheduled_time: number | null;
  schedule_kind: string;
  timezone: string | null;
  commit_outcome: string;
  push_outcome: string;
  resolution_source?: string | null;
  last_error: string | null;
  retry_count: number;
  created_at: number;
  updated_at: number;
}

export interface RemoteCheckResult {
  status: "present" | "unconfirmed";
  exact_match: boolean;
  remote_tip_oid: string | null;
  detail: string;
}

export interface PushAttemptResult {
  outcome: "success" | "rejected" | "pre_send_failed" | "unknown";
  code: string | null;
  detail: string;
}

export interface RecurringRuleInput {
  repository_id: number;
  name: string;
  frequency: "daily" | "weekdays" | "weekly" | "custom_days";
  days_of_week: string;
  local_time: string;
  start_date: string;
  end_date: string | null;
  max_occurrences: number | null;
  target_branch: string;
  execution_mode: "commit_only" | "commit_and_push";
  remote_name: string | null;
}

export interface RecurringRuleWithMeta {
  id: number;
  repository_id: number;
  name: string;
  frequency: string;
  days_of_week: string;
  local_time: string;
  timezone: string;
  start_date: string;
  end_date: string | null;
  max_occurrences: number | null;
  occurrences_materialized: number;
  target_branch: string;
  execution_mode: string;
  remote_name: string | null;
  consumption_mode: "fifo" | "selected";
  status: "active" | "paused" | "completed";
  eligible_draft_count: number;
  created_at: number;
  updated_at: number;
}

export interface RepositoryRemovalImpact {
  repository_id: number;
  repository_name: string;
  draft_count: number;
  scheduled_count: number;
  active_jobs_count: number;
  uncertain_count: number;
  running_count: number;
  recurring_rules_count: number;
  snapshots_count: number;
  referenced_snapshot_bytes: number;
  reclaimable_snapshot_bytes: number;
  can_remove: boolean;
  block_reason: string | null;
}

export interface ResolvedOccurrence {
  occurrence_key: string;
  local_date: string;
  local_time: string;
  scheduled_time: number;
  dst_note: string | null;
  dst_explanation: string | null;
}

export interface UpdateCheckResult {
  current_version: string;
  latest_version: string | null;
  update_available: boolean;
  release_url: string;
  status: "up_to_date" | "available" | "error";
  message: string | null;
}

export interface DiagnosticsBundle {
  generated_at: number;
  app_version: string;
  os: string;
  arch: string;
  schema_version: number;
  scheduler_paused: boolean;
  repository_count: number;
  scheduled_jobs: number;
  running_jobs: number;
  push_pending_jobs: number;
  uncertain_jobs: number;
  uncertain_attempts: number;
  manual_override_resolutions?: number;
  snapshot_bytes: number;
  snapshot_blobs: number;
  recurring_rules: number;
  sandbox_mode: boolean;
  log_excerpt: string[];
  privacy_notice: string;
}

export interface ShutdownStatus {
  scheduled_count: number;
  running_count: number;
  push_pending_count: number;
  uncertain_count: number;
  requires_warning: boolean;
  warning_message: string | null;
}
