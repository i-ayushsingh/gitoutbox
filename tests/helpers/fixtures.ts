import type { ActivityEvent, Change, QueueItem, Repository } from "../../src/lib/ipc";

export function makeRepo(overrides: Partial<Repository> = {}): Repository {
  return {
    id: 1,
    path: "C:\\repos\\demo",
    name: "demo",
    created_at: 1700000000,
    ...overrides,
  };
}

export function makeChange(overrides: Partial<Change> = {}): Change {
  const path = overrides.path ?? "src/app.ts";
  const lastSlash = path.lastIndexOf("/");
  const directory = lastSlash >= 0 ? path.slice(0, lastSlash) : "";
  const filename = lastSlash >= 0 ? path.slice(lastSlash + 1) : path;
  return {
    path,
    filename,
    directory,
    original_path: null,
    change_type: "modified",
    staged: false,
    ...overrides,
  };
}

export function makeQueueItem(overrides: Partial<QueueItem> = {}): QueueItem {
  return {
    id: 10,
    queue_id: 1,
    repository_id: 1,
    title: "feat: sample",
    commit_message: "feat: sample commit",
    target_branch: "main",
    execution_mode: "commit_only",
    status: "Draft",
    scheduled_time: null,
    commit_hash: null,
    last_error: null,
    files: [{ path: "src/app.ts", original_path: null, change_type: "modified" }],
    updated_at: 1700000000,
    ...overrides,
  };
}

export function makeActivityEvent(overrides: Partial<ActivityEvent> = {}): ActivityEvent {
  return {
    id: 1,
    ts: 1700000100,
    level: "info",
    repository_id: 1,
    queue_item_id: 10,
    event_type: "completed",
    message: "Completed commit abc1234",
    metadata: null,
    commit_message: "feat: sample commit",
    commit_hash: "abc1234567890",
    ...overrides,
  };
}
