/**
 * Single-source delivery count selector covering both legacy `queue_items`
 * and durable `delivery_jobs` (Phase 6B).
 *
 * Prevents double-counting whenever a `delivery_job` is linked to a legacy
 * `queue_item_id`.
 */

import type { DeliveryJob, QueueItem } from "./ipc";

export interface UnifiedDeliveryCounts {
  scheduled: number;
  waiting: number;
  running: number;
  paused: number;
  uncertain: number;
  completed: number;
  cancelled: number;
  /** Scheduled + waiting + running + paused + uncertain */
  totalActive: number;
  /** Paused + uncertain + failed */
  attention: number;
  /** Independent delivery jobs not linked to any legacy queue_item_id */
  independentJobs: number;
  /** Earliest future timestamp across genuinely executable Scheduled/pending operations only */
  nextDeliveryTime: number | null;
}

export function summarizeDeliveryCounts(
  legacyItems: QueueItem[],
  deliveryJobs: DeliveryJob[],
  nowSecs = Math.floor(Date.now() / 1000),
): UnifiedDeliveryCounts {
  const managedItemIds = new Set<number>();
  let scheduled = 0;
  let waiting = 0;
  let running = 0;
  let paused = 0;
  let uncertain = 0;
  let completed = 0;
  let cancelled = 0;
  let independentJobs = 0;
  let nextDeliveryTime: number | null = null;

  // Only genuinely executable scheduled operations count toward nextDeliveryTime
  // (excludes uncertain, paused, waiting_dependency, and PushPending).
  const trackExecutableNext = (ts: number | null | undefined) => {
    if (ts == null || ts < nowSecs - 60) return;
    if (nextDeliveryTime == null || ts < nextDeliveryTime) {
      nextDeliveryTime = ts;
    }
  };

  for (const job of deliveryJobs) {
    if (job.queue_item_id != null) {
      managedItemIds.add(job.queue_item_id);
    } else if (
      job.status === "pending" ||
      job.status === "waiting_dependency" ||
      job.status === "running" ||
      job.status === "paused" ||
      job.status === "uncertain" ||
      job.status === "failed"
    ) {
      independentJobs += 1;
    }
    switch (job.status) {
      case "pending":
        scheduled += 1;
        trackExecutableNext(job.scheduled_time);
        break;
      case "waiting_dependency":
        waiting += 1;
        break;
      case "running":
        running += 1;
        break;
      case "paused":
        paused += 1;
        break;
      case "uncertain":
      case "failed":
        uncertain += 1;
        break;
      case "completed":
        completed += 1;
        break;
      case "cancelled":
        cancelled += 1;
        break;
    }
  }

  for (const item of legacyItems) {
    // Skip any legacy queue item already represented by a durable delivery_job.
    if (managedItemIds.has(item.id)) continue;
    switch (item.status) {
      case "Scheduled":
        scheduled += 1;
        trackExecutableNext(item.scheduled_time);
        break;
      case "PushPending":
        waiting += 1;
        break;
      case "Running":
      case "Validating":
      case "Staging":
      case "Committing":
      case "Pushing":
        running += 1;
        break;
      case "Paused":
        paused += 1;
        break;
      case "Failed":
        uncertain += 1;
        break;
      case "Completed":
      case "Delivered":
        completed += 1;
        break;
      case "Skipped":
        cancelled += 1;
        break;
    }
  }

  const totalActive = scheduled + waiting + running + paused + uncertain;
  const attention = paused + uncertain;

  return {
    scheduled,
    waiting,
    running,
    paused,
    uncertain,
    completed,
    cancelled,
    totalActive,
    attention,
    independentJobs,
    nextDeliveryTime,
  };
}
