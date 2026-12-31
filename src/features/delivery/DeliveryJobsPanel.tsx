import {
  AlertTriangle,
  CalendarClock,
  GitCommitHorizontal,
  GitPullRequestArrow,
  Pause,
  Pencil,
  Play,
  Plus,
  Repeat,
  Search,
  Send,
  ShieldAlert,
  Trash2,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { Badge, Button, Input } from "../../components/ui";
import { useAppearance } from "../../design-system/themes/themeEngine";
import {
  api,
  type DeliveryJob,
  formatAppError,
  type OutgoingCommits,
  type RecurringRuleWithMeta,
  type Repository,
  type ResolvedOccurrence,
} from "../../lib/ipc";
import { cn } from "../../lib/utils";
import { formatDateTime } from "../scheduling/scheduleUtils";
import {
  IndependentDeliveryDialog,
  RecurringRuleDialog,
  RescheduleDeliveryJobDialog,
  ScheduleExistingCommitDialog,
} from "./DeliveryWorkflowDialogs";

function formatJobStatus(status: string): {
  label: string;
  variant: "neutral" | "info" | "success" | "warning" | "error";
} {
  switch (status) {
    case "completed":
      return { label: "Completed", variant: "success" };
    case "running":
      return { label: "Running", variant: "info" };
    case "pending":
      return { label: "Scheduled", variant: "info" };
    case "waiting_dependency":
      return { label: "Waiting on commit", variant: "neutral" };
    case "paused":
      return { label: "Paused", variant: "warning" };
    case "uncertain":
      return { label: "Needs remote check", variant: "error" };
    case "failed":
      return { label: "Failed", variant: "error" };
    case "cancelled":
      return { label: "Cancelled", variant: "neutral" };
    default:
      return { label: status.replaceAll("_", " "), variant: "neutral" };
  }
}

type JobFilter = "all" | "active" | "waiting" | "attention" | "completed" | "cancelled";

export function DeliveryJobsPanel({
  repositoryId,
  repositories,
  externalQuery,
  onJobsChanged,
}: {
  repositoryId: number;
  repositories?: Repository[];
  /** When provided by OutboxView, hides the panel's own search bar to prevent duplicate inputs. */
  externalQuery?: string;
  onJobsChanged?: (jobs: DeliveryJob[]) => void;
}) {
  const { timeFormat } = useAppearance();
  const repoList = useMemo(
    () =>
      repositories && repositories.length > 0
        ? repositories
        : [{ id: repositoryId, name: `Repository #${repositoryId}`, path: "", created_at: 0 }],
    [repositories, repositoryId],
  );
  const [jobs, setJobs] = useState<DeliveryJob[]>([]);
  const [rules, setRules] = useState<RecurringRuleWithMeta[]>([]);
  const [filter, setFilter] = useState<JobFilter>("all");
  const [localQuery, setLocalQuery] = useState("");
  const effectiveQuery = externalQuery !== undefined ? externalQuery : localQuery;
  const [selectedJobId, setSelectedJobId] = useState<number | null>(null);
  const [selectedRulePreview, setSelectedRulePreview] = useState<{
    ruleId: number;
    items: ResolvedOccurrence[];
  } | null>(null);
  const [outgoing, setOutgoing] = useState<OutgoingCommits | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<number | null>(null);
  const [deliveryDialogOpen, setDeliveryDialogOpen] = useState(false);
  const [existingDialogOpen, setExistingDialogOpen] = useState(false);
  const [rescheduleJob, setRescheduleJob] = useState<DeliveryJob | null>(null);
  const [ruleDialogOpen, setRuleDialogOpen] = useState(false);
  const [editingRule, setEditingRule] = useState<RecurringRuleWithMeta | null>(null);

  const load = useCallback(() => {
    void api
      .listDeliveryJobs(repositoryId)
      .then((res) => {
        setJobs(res);
        onJobsChanged?.(res);
      })
      .catch(() => setJobs([]));
    void api
      .listRecurringRules(repositoryId)
      .then(setRules)
      .catch(() => setRules([]));
  }, [repositoryId, onJobsChanged]);

  useEffect(() => {
    load();
  }, [load]);

  const filteredJobs = useMemo(() => {
    const q = effectiveQuery.trim().toLowerCase();
    return jobs.filter((job) => {
      const matchesFilter =
        filter === "all"
          ? true
          : filter === "active"
            ? ["pending", "running"].includes(job.status)
            : filter === "waiting"
              ? job.status === "waiting_dependency"
              : filter === "attention"
                ? ["paused", "uncertain", "failed"].includes(job.status)
                : filter === "completed"
                  ? job.status === "completed"
                  : job.status === "cancelled";
      if (!matchesFilter) return false;
      if (!q) return true;
      return (
        String(job.id).includes(q) ||
        job.job_kind.includes(q) ||
        job.target_branch.toLowerCase().includes(q) ||
        (job.remote_name ?? "").toLowerCase().includes(q) ||
        (job.target_commit_oid ?? "").toLowerCase().includes(q)
      );
    });
  }, [jobs, filter, effectiveQuery]);

  const selectedJob = jobs.find((j) => j.id === selectedJobId) ?? null;

  const handleCheckRemote = async (jobId: number) => {
    setBusyId(jobId);
    setStatusMessage(null);
    try {
      const res = await api.checkRemoteDeliveryJob(jobId);
      setStatusMessage(res.detail);
      load();
    } catch (e) {
      setStatusMessage(formatAppError(e));
    } finally {
      setBusyId(null);
    }
  };

  const handleRetryPush = async (jobId: number) => {
    setBusyId(jobId);
    setStatusMessage(null);
    try {
      const res = await api.retryPushDeliveryJob(jobId);
      setStatusMessage(res.detail);
      load();
    } catch (e) {
      setStatusMessage(formatAppError(e));
    } finally {
      setBusyId(null);
    }
  };

  const handleCancel = async (jobId: number) => {
    setBusyId(jobId);
    setStatusMessage(null);
    try {
      await api.cancelDeliveryJob(jobId);
      load();
    } catch (e) {
      setStatusMessage(formatAppError(e));
    } finally {
      setBusyId(null);
    }
  };

  const handlePreviewOutgoing = async (commitOid: string, branch: string, remoteName: string) => {
    try {
      const info = await api.inspectOutgoingCommits(repositoryId, remoteName, branch, commitOid);
      setOutgoing(info);
    } catch (e) {
      setStatusMessage(String(e));
    }
  };

  const handlePreviewRule = async (ruleId: number) => {
    try {
      const items = await api.previewRecurringOccurrences(ruleId, 6);
      setSelectedRulePreview({ ruleId, items });
    } catch (e) {
      setStatusMessage(String(e));
    }
  };

  const repoName = repoList.find((r) => r.id === repositoryId)?.name ?? `Repo #${repositoryId}`;

  return (
    <div className="space-y-4">
      {/* Unified Action Bar (no duplicate search bar when embedded in OutboxView) */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1.5">
          <Button variant="primary" size="sm" onClick={() => setDeliveryDialogOpen(true)}>
            <Plus className="size-3.5" aria-hidden="true" />
            New delivery
          </Button>
          <Button variant="outline" size="sm" onClick={() => setExistingDialogOpen(true)}>
            <Send className="size-3.5" aria-hidden="true" />
            Push existing commit
          </Button>
          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              setEditingRule(null);
              setRuleDialogOpen(true);
            }}
          >
            <Repeat className="size-3.5" aria-hidden="true" />
            New recurring rule
          </Button>
        </div>

        {externalQuery === undefined && (
          <div className="relative w-full sm:w-56">
            <Search className="pointer-events-none absolute top-2 left-2.5 size-3.5 text-[var(--color-tertiary)]" />
            <Input
              value={localQuery}
              onChange={(e) => setLocalQuery(e.target.value)}
              placeholder="Filter jobs…"
              className="h-8 pl-8 text-[12px]"
            />
          </div>
        )}
      </div>

      {statusMessage && (
        <div
          role="status"
          className="rounded-[8px] border border-[var(--color-border)] bg-[var(--color-workspace)] px-3 py-2 text-[12px] text-[var(--color-secondary)]"
        >
          {statusMessage}
        </div>
      )}

      {/* Status filter pills */}
      <div className="flex flex-wrap items-center gap-1">
        {(
          [
            { id: "all", label: `All (${jobs.length})` },
            {
              id: "active",
              label: `Active (${jobs.filter((j) => ["pending", "running"].includes(j.status)).length})`,
            },
            {
              id: "waiting",
              label: `Waiting (${jobs.filter((j) => j.status === "waiting_dependency").length})`,
            },
            {
              id: "attention",
              label: `Attention (${jobs.filter((j) => ["paused", "uncertain", "failed"].includes(j.status)).length})`,
            },
            {
              id: "completed",
              label: `Completed (${jobs.filter((j) => j.status === "completed").length})`,
            },
            {
              id: "cancelled",
              label: `Cancelled (${jobs.filter((j) => j.status === "cancelled").length})`,
            },
          ] as const
        ).map((opt) => (
          <button
            key={opt.id}
            type="button"
            onClick={() => setFilter(opt.id)}
            className={cn(
              "rounded-[7px] px-2.5 py-1 text-[11px] font-medium transition-colors cursor-pointer",
              filter === opt.id
                ? "bg-[var(--color-control)] text-[var(--color-text)]"
                : "text-[var(--color-secondary)] hover:bg-[var(--color-hover)] hover:text-[var(--color-text)]",
            )}
          >
            {opt.label}
          </button>
        ))}
      </div>

      {/* Main Delivery Jobs List + Contextual Dependency Inspector */}
      <div className="grid grid-cols-1 gap-4 xl:grid-cols-[minmax(0,1fr)_320px]">
        <section className="space-y-2 rounded-[10px] border border-[var(--color-border)] bg-[var(--color-surface)] p-4">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <CalendarClock className="size-4 text-[var(--color-accent)]" aria-hidden="true" />
              <h3 className="text-[13px] font-semibold text-[var(--color-text)]">
                Delivery jobs · {repoName}
              </h3>
            </div>
            <Badge variant="neutral">{filteredJobs.length}</Badge>
          </div>

          {filteredJobs.length === 0 ? (
            <p className="py-4 text-center text-[12px] text-[var(--color-tertiary)]">
              No delivery jobs match the current filter.
            </p>
          ) : (
            <ul className="divide-y divide-[var(--color-border-subtle)] rounded-[8px] border border-[var(--color-border-subtle)] bg-[var(--color-workspace)]">
              {filteredJobs.map((job) => {
                const st = formatJobStatus(job.status);
                const selected = selectedJobId === job.id;
                const depJob = job.depends_on_job_id
                  ? jobs.find((j) => j.id === job.depends_on_job_id)
                  : null;
                return (
                  <li
                    key={job.id}
                    className={cn(
                      "space-y-1.5 px-3 py-2.5 text-[12px] transition-colors",
                      selected && "bg-[var(--color-selected)]",
                    )}
                  >
                    <button
                      type="button"
                      onClick={() => setSelectedJobId(job.id)}
                      className="flex w-full flex-wrap items-center justify-between gap-2 text-left cursor-pointer"
                    >
                      <div className="flex min-w-0 items-center gap-2">
                        {job.job_kind === "commit" ? (
                          <GitCommitHorizontal className="size-3.5 shrink-0 text-[var(--color-secondary)]" />
                        ) : (
                          <GitPullRequestArrow className="size-3.5 shrink-0 text-[var(--color-info)]" />
                        )}
                        <span className="font-medium capitalize text-[var(--color-text)]">
                          {job.job_kind} job #{job.id}
                        </span>
                        <span className="truncate font-[family-name:var(--font-mono)] text-[11px] text-[var(--color-tertiary)]">
                          {job.target_branch}
                          {job.remote_name ? ` → ${job.remote_name}` : ""}
                          {job.target_commit_oid ? ` · ${job.target_commit_oid.slice(0, 7)}` : ""}
                        </span>
                      </div>
                      <div className="flex items-center gap-1.5">
                        {depJob && (
                          <Badge variant={depJob.status === "completed" ? "success" : "neutral"}>
                            after #{depJob.id} ({formatJobStatus(depJob.status).label})
                          </Badge>
                        )}
                        <Badge variant={st.variant}>{st.label}</Badge>
                      </div>
                    </button>

                    <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-[var(--color-tertiary)]">
                      <span className="tabular-nums">
                        {job.scheduled_time
                          ? `Scheduled ${formatDateTime(job.scheduled_time, timeFormat)}`
                          : "Unscheduled"}
                        {job.schedule_kind === "recurring" ? " · recurring" : ""}
                      </span>
                      <span>
                        Commit: {job.commit_outcome} · Push: {job.push_outcome}
                      </span>
                    </div>

                    {job.last_error && (
                      <p className="flex items-start gap-1.5 text-[11px] text-[var(--color-warning)]">
                        {job.status === "uncertain" ? (
                          <ShieldAlert className="mt-0.5 size-3 shrink-0 text-[var(--color-error)]" />
                        ) : (
                          <AlertTriangle className="mt-0.5 size-3 shrink-0" />
                        )}
                        <span className="break-words">{job.last_error}</span>
                      </p>
                    )}

                    <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                      {job.job_kind === "push" &&
                        job.target_commit_oid &&
                        job.remote_name &&
                        (job.status === "uncertain" || job.status === "paused") && (
                          <>
                            <Button
                              variant="outline"
                              size="sm"
                              className="h-6 px-2 text-[11px]"
                              disabled={busyId === job.id}
                              onClick={() => void handleCheckRemote(job.id)}
                            >
                              Check remote
                            </Button>
                            {job.status === "paused" && (
                              <Button
                                variant="outline"
                                size="sm"
                                className="h-6 px-2 text-[11px]"
                                disabled={busyId === job.id}
                                onClick={() => void handleRetryPush(job.id)}
                              >
                                Retry push
                              </Button>
                            )}
                          </>
                        )}
                      {(job.status === "pending" ||
                        job.status === "waiting_dependency" ||
                        job.status === "paused") && (
                        <Button
                          variant="outline"
                          size="sm"
                          className="h-6 px-2 text-[11px]"
                          onClick={() => setRescheduleJob(job)}
                        >
                          Reschedule
                        </Button>
                      )}
                      {job.job_kind === "push" && job.target_commit_oid && job.remote_name && (
                        <Button
                          variant="ghost"
                          size="sm"
                          className="h-6 px-2 text-[11px]"
                          onClick={() =>
                            void handlePreviewOutgoing(
                              job.target_commit_oid ?? "",
                              job.target_branch,
                              job.remote_name ?? "origin",
                            )
                          }
                        >
                          Outgoing commits
                        </Button>
                      )}
                      {(job.status === "pending" ||
                        job.status === "waiting_dependency" ||
                        job.status === "paused") && (
                        <Button
                          variant="ghost"
                          size="sm"
                          className="h-6 px-2 text-[11px] text-[var(--color-tertiary)] hover:text-[var(--color-error)]"
                          disabled={busyId === job.id}
                          onClick={() => void handleCancel(job.id)}
                        >
                          Cancel
                        </Button>
                      )}
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </section>

        {/* Contextual Dependency & Job Inspector */}
        <aside className="space-y-3 rounded-[10px] border border-[var(--color-border)] bg-[var(--color-surface)] p-4 text-[12px]">
          <h4 className="text-[11px] font-semibold uppercase tracking-[0.06em] text-[var(--color-tertiary)]">
            Job inspector
          </h4>
          {selectedJob ? (
            <dl className="space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <dt className="text-[var(--color-secondary)]">Kind</dt>
                <dd className="font-medium capitalize text-[var(--color-text)]">
                  {selectedJob.job_kind}
                </dd>
              </div>
              <div className="flex items-center justify-between gap-2">
                <dt className="text-[var(--color-secondary)]">Status</dt>
                <dd>
                  <Badge variant={formatJobStatus(selectedJob.status).variant}>
                    {formatJobStatus(selectedJob.status).label}
                  </Badge>
                </dd>
              </div>
              <div className="flex items-center justify-between gap-2">
                <dt className="text-[var(--color-secondary)]">Branch</dt>
                <dd className="font-[family-name:var(--font-mono)] text-[var(--color-text)]">
                  {selectedJob.target_branch}
                </dd>
              </div>
              {selectedJob.remote_name && (
                <div className="flex items-center justify-between gap-2">
                  <dt className="text-[var(--color-secondary)]">Remote</dt>
                  <dd className="font-[family-name:var(--font-mono)] text-[var(--color-text)]">
                    {selectedJob.remote_name}
                  </dd>
                </div>
              )}
              {selectedJob.scheduled_time && (
                <div className="flex items-center justify-between gap-2">
                  <dt className="text-[var(--color-secondary)]">Scheduled</dt>
                  <dd className="font-[family-name:var(--font-mono)] text-[11px] tabular-nums text-[var(--color-text)]">
                    {formatDateTime(selectedJob.scheduled_time, timeFormat)}
                  </dd>
                </div>
              )}
              {selectedJob.target_commit_oid && (
                <div>
                  <dt className="text-[var(--color-secondary)]">Approved OID</dt>
                  <dd className="mt-0.5 break-all font-[family-name:var(--font-mono)] text-[10px] text-[var(--color-text)]">
                    {selectedJob.target_commit_oid}
                  </dd>
                </div>
              )}
              {selectedJob.depends_on_job_id && (
                <div className="flex items-center justify-between gap-2">
                  <dt className="text-[var(--color-secondary)]">Depends on</dt>
                  <dd className="font-[family-name:var(--font-mono)] text-[var(--color-text)]">
                    Commit job #{selectedJob.depends_on_job_id}
                  </dd>
                </div>
              )}
              <div className="border-t border-[var(--color-border-subtle)] pt-2.5 text-[11px] leading-relaxed text-[var(--color-tertiary)]">
                Cancelling a push job preserves any completed local commit. Always run Check remote
                before retrying an uncertain push.
              </div>
            </dl>
          ) : (
            <p className="text-[11px] leading-relaxed text-[var(--color-tertiary)]">
              Select a delivery job to inspect dependencies, commit OID, schedule time, and safe
              recovery options.
            </p>
          )}
        </aside>
      </div>

      {/* Outgoing Commits Disclosure */}
      {outgoing && (
        <section className="space-y-2 rounded-[10px] border border-[color-mix(in_srgb,var(--color-warning)_35%,transparent)] bg-[var(--color-surface)] p-4">
          <div className="flex items-center justify-between">
            <h4 className="text-[12px] font-semibold text-[var(--color-text)]">
              Outgoing commits to {outgoing.remote_name}/{outgoing.target_branch}
            </h4>
            <Badge variant={outgoing.earlier_commits_included ? "warning" : "info"}>
              {outgoing.commits.length} commit{outgoing.commits.length === 1 ? "" : "s"}
            </Badge>
          </div>
          {outgoing.note && (
            <p className="text-[11px] text-[var(--color-warning)]">{outgoing.note}</p>
          )}
          <ul className="divide-y divide-[var(--color-border-subtle)] rounded-[8px] border border-[var(--color-border-subtle)] bg-[var(--color-workspace)]">
            {outgoing.commits.map((c) => (
              <li
                key={c.oid}
                className="flex items-center gap-2 px-3 py-1.5 font-[family-name:var(--font-mono)] text-[11px]"
              >
                <span className="text-[var(--color-accent)]">{c.short_oid}</span>
                <span className="truncate font-sans text-[var(--color-text)]">{c.subject}</span>
                {c.author && (
                  <span className="ml-auto shrink-0 font-sans text-[10px] text-[var(--color-tertiary)]">
                    {c.author}
                  </span>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}

      {/* Recurring Rules */}
      <section className="space-y-2 rounded-[10px] border border-[var(--color-border)] bg-[var(--color-surface)] p-4">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Repeat className="size-4 text-[var(--color-accent)]" aria-hidden="true" />
            <h3 className="text-[13px] font-semibold text-[var(--color-text)]">
              Recurring schedules
            </h3>
            <Badge variant="neutral">{rules.length}</Badge>
          </div>
        </div>
        {rules.length === 0 ? (
          <p className="text-[12px] text-[var(--color-tertiary)]">
            Recurring rules only dispatch explicitly approved drafts — never empty or arbitrary
            commits.
          </p>
        ) : (
          <ul className="divide-y divide-[var(--color-border-subtle)] rounded-[8px] border border-[var(--color-border-subtle)] bg-[var(--color-workspace)]">
            {rules.map((rule) => {
              const exhaustedSelected =
                rule.consumption_mode === "selected" && rule.eligible_draft_count === 0;
              return (
                <li key={rule.id} className="space-y-1.5 px-3 py-2.5 text-[12px]">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                      <span className="font-medium text-[var(--color-text)]">{rule.name}</span>
                      <span className="font-[family-name:var(--font-mono)] text-[11px] text-[var(--color-tertiary)]">
                        {rule.frequency} · {rule.local_time} ({rule.timezone}) ·{" "}
                        {rule.target_branch}
                      </span>
                      <Badge variant="neutral">
                        {rule.consumption_mode === "selected" ? "Selected drafts" : "Auto FIFO"}
                      </Badge>
                    </div>
                    <div className="flex items-center gap-1.5">
                      <Badge
                        variant={
                          exhaustedSelected
                            ? "warning"
                            : rule.eligible_draft_count > 0
                              ? "info"
                              : "warning"
                        }
                      >
                        {exhaustedSelected
                          ? "No selected drafts remaining"
                          : `${rule.eligible_draft_count} eligible draft${rule.eligible_draft_count === 1 ? "" : "s"}`}
                      </Badge>
                      <Badge variant={rule.status === "active" ? "success" : "neutral"}>
                        {rule.status === "active"
                          ? "Active"
                          : rule.status === "paused"
                            ? "Paused"
                            : "Completed"}
                      </Badge>
                    </div>
                  </div>
                  {exhaustedSelected && (
                    <p className="flex items-center gap-1.5 text-[11px] text-[var(--color-warning)]">
                      <AlertTriangle className="size-3 shrink-0" />
                      <span>
                        Selected draft list is exhausted. Paused safely (never falls back to FIFO).
                      </span>
                    </p>
                  )}
                  <div className="flex flex-wrap items-center gap-1.5">
                    {exhaustedSelected && (
                      <Button
                        variant="outline"
                        size="sm"
                        className="h-6 px-2 text-[11px]"
                        onClick={() => {
                          setEditingRule(rule);
                          setRuleDialogOpen(true);
                        }}
                      >
                        Assign drafts
                      </Button>
                    )}
                    <Button
                      variant="outline"
                      size="sm"
                      className="h-6 px-2 text-[11px]"
                      onClick={() => void handlePreviewRule(rule.id)}
                    >
                      Preview occurrences
                    </Button>
                    <Button
                      variant="ghost"
                      size="sm"
                      className="h-6 px-2 text-[11px]"
                      onClick={() => {
                        setEditingRule(rule);
                        setRuleDialogOpen(true);
                      }}
                    >
                      <Pencil className="size-3" /> Edit
                    </Button>
                    <Button
                      variant="ghost"
                      size="sm"
                      className="h-6 px-2 text-[11px]"
                      disabled={rule.status !== "active" && exhaustedSelected}
                      title={
                        rule.status !== "active" && exhaustedSelected
                          ? "Assign eligible drafts before resuming this selected-draft rule."
                          : undefined
                      }
                      onClick={() =>
                        void api
                          .toggleRecurringRule(rule.id, rule.status === "active")
                          .then(load)
                          .catch((e) => setStatusMessage(formatAppError(e)))
                      }
                    >
                      {rule.status === "active" ? (
                        <>
                          <Pause className="size-3" /> Pause
                        </>
                      ) : (
                        <>
                          <Play className="size-3" /> Resume
                        </>
                      )}
                    </Button>
                    <Button
                      variant="ghost"
                      size="sm"
                      className="h-6 px-2 text-[11px] text-[var(--color-tertiary)] hover:text-[var(--color-error)]"
                      onClick={() => void api.deleteRecurringRule(rule.id).then(load)}
                    >
                      <Trash2 className="size-3" /> Delete
                    </Button>
                  </div>
                  {selectedRulePreview?.ruleId === rule.id && (
                    <ul className="mt-1.5 space-y-1 rounded-[6px] border border-[var(--color-border-subtle)] bg-[var(--color-surface)] p-2 font-[family-name:var(--font-mono)] text-[11px]">
                      {selectedRulePreview.items.map((occ) => (
                        <li
                          key={occ.occurrence_key}
                          className="flex items-center justify-between gap-2"
                        >
                          <span className="text-[var(--color-text)]">
                            {occ.local_date} {occ.local_time}
                          </span>
                          {occ.dst_note ? (
                            <Badge variant="warning">{occ.dst_note.replaceAll("_", " ")}</Badge>
                          ) : (
                            <span className="text-[10px] text-[var(--color-tertiary)]">
                              Exact local
                            </span>
                          )}
                        </li>
                      ))}
                    </ul>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </section>

      <IndependentDeliveryDialog
        open={deliveryDialogOpen}
        onOpenChange={setDeliveryDialogOpen}
        repositories={repoList}
        initialRepoId={repositoryId}
        onCreated={(msg) => {
          setStatusMessage(msg);
          load();
        }}
      />

      <ScheduleExistingCommitDialog
        open={existingDialogOpen}
        onOpenChange={setExistingDialogOpen}
        repositories={repoList}
        initialRepoId={repositoryId}
        onCreated={(msg) => {
          setStatusMessage(msg);
          load();
        }}
      />

      <RescheduleDeliveryJobDialog
        job={rescheduleJob}
        repositoryName={repoName}
        allJobs={jobs}
        onOpenChange={(o) => !o && setRescheduleJob(null)}
        onRescheduled={(msg) => {
          setStatusMessage(msg);
          setRescheduleJob(null);
          load();
        }}
      />

      <RecurringRuleDialog
        open={ruleDialogOpen}
        onOpenChange={setRuleDialogOpen}
        repositories={repoList}
        initialRepoId={repositoryId}
        editingRule={editingRule}
        onSaved={(msg) => {
          setStatusMessage(msg);
          load();
        }}
      />
    </div>
  );
}
