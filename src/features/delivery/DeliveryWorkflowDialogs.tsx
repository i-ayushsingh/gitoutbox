import {
  AlertTriangle,
  CalendarClock,
  GitCommitHorizontal,
  GitPullRequestArrow,
  Loader2,
  Repeat,
  Search,
  Send,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import {
  Badge,
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Input,
} from "../../components/ui";
import {
  api,
  type LocalCommit,
  type OutgoingCommits,
  type QueueItem,
  type RecurringRuleInput,
  type RecurringRuleWithMeta,
  type RemoteInfo,
  type Repository,
  type ResolvedOccurrence,
} from "../../lib/ipc";
import { cn } from "../../lib/utils";

export type DeliveryWorkflowMode =
  | "commit_now"
  | "commit_later"
  | "commit_only"
  | "commit_now_push_now"
  | "commit_now_push_later"
  | "independent"
  | "batch_push_at_end";

const DELIVERY_MODES: {
  id: DeliveryWorkflowMode;
  label: string;
  desc: string;
  needsRemote: boolean;
  needsCommitTime: boolean;
  needsPushTime: boolean;
  immediate: boolean;
}[] = [
  {
    id: "commit_only",
    label: "Commit only",
    desc: "Schedule local commit creation with zero push jobs.",
    needsRemote: false,
    needsCommitTime: true,
    needsPushTime: false,
    immediate: false,
  },
  {
    id: "commit_later",
    label: "Commit later",
    desc: "Schedule a local commit at an exact date and time.",
    needsRemote: false,
    needsCommitTime: true,
    needsPushTime: false,
    immediate: false,
  },
  {
    id: "commit_now",
    label: "Commit now",
    desc: "Execute approved local commit immediately (no push).",
    needsRemote: false,
    needsCommitTime: false,
    needsPushTime: false,
    immediate: true,
  },
  {
    id: "commit_now_push_now",
    label: "Commit now & push immediately",
    desc: "Create the commit now and immediately push that exact OID.",
    needsRemote: true,
    needsCommitTime: false,
    needsPushTime: false,
    immediate: true,
  },
  {
    id: "commit_now_push_later",
    label: "Commit now & push later",
    desc: "Create the local commit now; push it later on schedule.",
    needsRemote: true,
    needsCommitTime: false,
    needsPushTime: true,
    immediate: true,
  },
  {
    id: "independent",
    label: "Schedule commit & push independently",
    desc: "Set separate commit and push schedules with dependency tracking.",
    needsRemote: true,
    needsCommitTime: true,
    needsPushTime: true,
    immediate: false,
  },
  {
    id: "batch_push_at_end",
    label: "Commit multiple & push at end",
    desc: "Commit selected drafts in order, then run one push at the end.",
    needsRemote: true,
    needsCommitTime: true,
    needsPushTime: true,
    immediate: false,
  },
];

function defaultDateTimeLocal(offsetMinutes: number): string {
  const d = new Date(Date.now() + offsetMinutes * 60_000);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function defaultDate(offsetDays = 0): string {
  const d = new Date(Date.now() + offsetDays * 86_400_000);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function toUnix(dtLocal: string): number | null {
  if (!dtLocal) return null;
  const ms = new Date(dtLocal).getTime();
  return Number.isFinite(ms) ? Math.floor(ms / 1000) : null;
}

const WEEKDAY_OPTIONS: { id: number; short: string; label: string }[] = [
  { id: 1, short: "M", label: "Monday" },
  { id: 2, short: "T", label: "Tuesday" },
  { id: 3, short: "W", label: "Wednesday" },
  { id: 4, short: "T", label: "Thursday" },
  { id: 5, short: "F", label: "Friday" },
  { id: 6, short: "S", label: "Saturday" },
  { id: 7, short: "S", label: "Sunday" },
];

export function IndependentDeliveryDialog({
  open,
  onOpenChange,
  repositories,
  initialRepoId,
  initialMode = "independent",
  onCreated,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  repositories: Repository[];
  initialRepoId: number;
  initialMode?: DeliveryWorkflowMode;
  onCreated: (message: string) => void;
}) {
  const [repoId, setRepoId] = useState(initialRepoId);
  const [mode, setMode] = useState<DeliveryWorkflowMode>(initialMode);
  const [drafts, setDrafts] = useState<QueueItem[]>([]);
  const [selectedDraftIds, setSelectedDraftIds] = useState<number[]>([]);
  const [remotes, setRemotes] = useState<RemoteInfo[]>([]);
  const [remoteName, setRemoteName] = useState("origin");
  const [branch, setBranch] = useState("main");
  const [branches, setBranches] = useState<string[]>([]);
  const [commitTime, setCommitTime] = useState(() => defaultDateTimeLocal(30));
  const [pushTime, setPushTime] = useState(() => defaultDateTimeLocal(90));
  const [confirmImmediate, setConfirmImmediate] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const selectedRepo = repositories.find((r) => r.id === repoId) ?? repositories[0];
  const modeMeta = DELIVERY_MODES.find((m) => m.id === mode) ?? DELIVERY_MODES[0];

  useEffect(() => {
    if (!open) return;
    setRepoId(initialRepoId);
    setMode(initialMode);
    setError(null);
    setConfirmImmediate(false);
  }, [open, initialRepoId, initialMode]);

  useEffect(() => {
    if (!open || !repoId) return;
    void api
      .listQueueItems(repoId)
      .then((items) => {
        const eligible = items.filter((i) => i.status === "Draft");
        setDrafts(eligible);
        setSelectedDraftIds((prev) => {
          const valid = prev.filter((id) => eligible.some((d) => d.id === id));
          if (valid.length > 0) return valid;
          return eligible[0] ? [eligible[0].id] : [];
        });
        if (eligible[0]) setBranch(eligible[0].target_branch);
      })
      .catch(() => setDrafts([]));
    void api
      .listRemotes(repoId)
      .then((rs) => {
        setRemotes(rs);
        if (rs[0]) setRemoteName(rs[0].name);
      })
      .catch(() => setRemotes([]));
    void api
      .listRepoBranches(repoId)
      .then((bs) => {
        setBranches(bs);
        if (bs.length > 0 && !bs.includes(branch)) setBranch(bs[0]);
      })
      .catch(() => setBranches([]));
  }, [open, repoId, branch]);

  const commitTs = toUnix(commitTime);
  const pushTs = toUnix(pushTime);
  const invalidTimes =
    modeMeta.needsCommitTime &&
    modeMeta.needsPushTime &&
    commitTs != null &&
    pushTs != null &&
    pushTs < commitTs;

  const canSubmit =
    selectedDraftIds.length > 0 &&
    !invalidTimes &&
    (!modeMeta.needsRemote || Boolean(remoteName.trim())) &&
    (!modeMeta.immediate || confirmImmediate);

  const toggleDraft = (id: number) => {
    if (mode === "batch_push_at_end") {
      setSelectedDraftIds((prev) =>
        prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id],
      );
    } else {
      setSelectedDraftIds([id]);
    }
  };

  const handleSubmit = async () => {
    if (!selectedRepo || selectedDraftIds.length === 0) return;
    setBusy(true);
    setError(null);
    try {
      const firstDraft = drafts.find((d) => d.id === selectedDraftIds[0]);
      const targetBranch = firstDraft?.target_branch || branch;

      if (mode === "commit_only" || mode === "commit_later") {
        await api.scheduleCommitJob(repoId, selectedDraftIds[0], targetBranch, commitTs);
        onCreated(`Scheduled commit-only job for draft #${selectedDraftIds[0]}.`);
      } else if (mode === "commit_now") {
        const oid = await api.executeItem(selectedDraftIds[0], selectedRepo.path);
        onCreated(`Created local commit ${oid.slice(0, 7)} (no push).`);
      } else if (mode === "commit_now_push_now") {
        const oid = await api.executeItem(selectedDraftIds[0], selectedRepo.path);
        const pushRes = await api.executePushExistingNow({
          repository_id: repoId,
          target_branch: targetBranch,
          remote_name: remoteName,
          commit_oid: oid,
        });
        onCreated(
          `Committed ${oid.slice(0, 7)} · Push outcome: ${pushRes.outcome}. ${pushRes.detail}`,
        );
      } else if (mode === "commit_now_push_later") {
        const oid = await api.executeItem(selectedDraftIds[0], selectedRepo.path);
        await api.scheduleExistingCommitPush({
          repository_id: repoId,
          target_branch: targetBranch,
          remote_name: remoteName,
          commit_oid: oid,
          scheduled_time: pushTs,
        });
        onCreated(
          `Committed ${oid.slice(0, 7)} and scheduled push to ${remoteName}/${targetBranch}.`,
        );
      } else if (mode === "independent") {
        const [cj, pj] = await api.scheduleCommitAndPushIndependent({
          repository_id: repoId,
          queue_item_id: selectedDraftIds[0],
          target_branch: targetBranch,
          remote_name: remoteName,
          commit_time: commitTs,
          push_time: pushTs,
        });
        onCreated(`Scheduled commit job #${cj.id} and dependent push job #${pj.id}.`);
      } else if (mode === "batch_push_at_end") {
        const items = selectedDraftIds.map((id, idx) => ({
          queue_item_id: id,
          target_branch: drafts.find((d) => d.id === id)?.target_branch || branch,
          scheduled_time: commitTs != null ? commitTs + idx * 60 : null,
        }));
        const [cjs, pj] = await api.scheduleBatchCommitAndPushAtEnd({
          repository_id: repoId,
          items,
          remote_name: remoteName,
          push_time: pushTs,
        });
        onCreated(
          `Scheduled ${cjs.length} commit job(s) and final push job #${pj.id} to ${remoteName}.`,
        );
      }
      onOpenChange(false);
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-2xl">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <CalendarClock className="size-4 text-[var(--color-accent)]" />
            Schedule delivery job
          </DialogTitle>
          <DialogDescription>
            Choose commit-only, immediate, or independent commit and push delivery. Every push
            targets an explicit remote, branch, and verified commit OID.
          </DialogDescription>
        </DialogHeader>

        <div className="max-h-[65vh] space-y-4 overflow-y-auto pr-1 text-[12px]">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <label className="space-y-1">
              <span className="text-[11px] font-medium text-[var(--color-secondary)]">
                Repository
              </span>
              <select
                value={repoId}
                onChange={(e) => setRepoId(Number(e.target.value))}
                className="h-8 w-full rounded-[7px] border border-[var(--color-border)] bg-[var(--color-workspace)] px-2.5 text-[12px] text-[var(--color-text)]"
              >
                {repositories.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.name}
                  </option>
                ))}
              </select>
            </label>
            <label className="space-y-1">
              <span className="text-[11px] font-medium text-[var(--color-secondary)]">
                Delivery mode
              </span>
              <select
                value={mode}
                onChange={(e) => {
                  setMode(e.target.value as DeliveryWorkflowMode);
                  setConfirmImmediate(false);
                }}
                className="h-8 w-full rounded-[7px] border border-[var(--color-border)] bg-[var(--color-workspace)] px-2.5 text-[12px] text-[var(--color-text)]"
              >
                {DELIVERY_MODES.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.label}
                  </option>
                ))}
              </select>
            </label>
          </div>

          <p className="rounded-[7px] border border-[var(--color-border-subtle)] bg-[var(--color-workspace)] px-3 py-2 text-[11px] text-[var(--color-secondary)]">
            {modeMeta.desc}
          </p>

          <div className="space-y-1.5">
            <span className="text-[11px] font-medium text-[var(--color-secondary)]">
              Approved draft{mode === "batch_push_at_end" ? "s (ordered)" : ""}
            </span>
            {drafts.length === 0 ? (
              <p className="rounded-[7px] border border-[var(--color-border-subtle)] bg-[var(--color-workspace)] px-3 py-2 text-[11px] text-[var(--color-tertiary)]">
                No eligible drafts in this repository. Create and review a draft first.
              </p>
            ) : (
              <ul className="max-h-36 divide-y divide-[var(--color-border-subtle)] overflow-y-auto rounded-[8px] border border-[var(--color-border)] bg-[var(--color-workspace)]">
                {drafts.map((d) => {
                  const checked = selectedDraftIds.includes(d.id);
                  return (
                    <li key={d.id}>
                      <button
                        type="button"
                        onClick={() => toggleDraft(d.id)}
                        className={cn(
                          "flex w-full items-center justify-between gap-2 px-3 py-2 text-left transition-colors",
                          checked ? "bg-[var(--color-selected)]" : "hover:bg-[var(--color-hover)]",
                        )}
                      >
                        <div className="min-w-0 flex-1">
                          <div className="truncate font-medium text-[var(--color-text)]">
                            {d.title}
                          </div>
                          <div className="font-[family-name:var(--font-mono)] text-[10px] text-[var(--color-tertiary)]">
                            {d.target_branch} · {d.files.length} file
                            {d.files.length === 1 ? "" : "s"}
                          </div>
                        </div>
                        <Badge variant={checked ? "info" : "neutral"}>
                          {checked ? "Selected" : "Select"}
                        </Badge>
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            {modeMeta.needsCommitTime && (
              <label htmlFor="dlv-commit-time" className="space-y-1">
                <span className="inline-flex items-center gap-1 text-[11px] font-medium text-[var(--color-secondary)]">
                  <GitCommitHorizontal className="size-3" />
                  Commit time (local)
                </span>
                <Input
                  id="dlv-commit-time"
                  type="datetime-local"
                  value={commitTime}
                  onChange={(e) => setCommitTime(e.target.value)}
                />
              </label>
            )}
            {modeMeta.needsPushTime && (
              <label htmlFor="dlv-push-time" className="space-y-1">
                <span className="inline-flex items-center gap-1 text-[11px] font-medium text-[var(--color-secondary)]">
                  <GitPullRequestArrow className="size-3" />
                  Push time (local)
                </span>
                <Input
                  id="dlv-push-time"
                  type="datetime-local"
                  value={pushTime}
                  onChange={(e) => setPushTime(e.target.value)}
                />
              </label>
            )}
            {modeMeta.needsRemote && (
              <>
                <label htmlFor="dlv-remote" className="space-y-1">
                  <span className="text-[11px] font-medium text-[var(--color-secondary)]">
                    Remote
                  </span>
                  {remotes.length > 0 ? (
                    <select
                      id="dlv-remote"
                      value={remoteName}
                      onChange={(e) => setRemoteName(e.target.value)}
                      className="h-8 w-full rounded-[7px] border border-[var(--color-border)] bg-[var(--color-workspace)] px-2.5 text-[12px] text-[var(--color-text)]"
                    >
                      {remotes.map((r) => (
                        <option key={r.name} value={r.name}>
                          {r.name} ({r.sanitized_url || "configured remote"})
                        </option>
                      ))}
                    </select>
                  ) : (
                    <Input
                      id="dlv-remote"
                      value={remoteName}
                      onChange={(e) => setRemoteName(e.target.value)}
                      placeholder="origin"
                    />
                  )}
                </label>
                <label htmlFor="dlv-dest-branch" className="space-y-1">
                  <span className="text-[11px] font-medium text-[var(--color-secondary)]">
                    Destination branch
                  </span>
                  {branches.length > 0 ? (
                    <select
                      id="dlv-dest-branch"
                      value={branch}
                      onChange={(e) => setBranch(e.target.value)}
                      className="h-8 w-full rounded-[7px] border border-[var(--color-border)] bg-[var(--color-workspace)] px-2.5 text-[12px] text-[var(--color-text)]"
                    >
                      {branches.map((b) => (
                        <option key={b} value={b}>
                          {b}
                        </option>
                      ))}
                    </select>
                  ) : (
                    <Input
                      id="dlv-dest-branch"
                      value={branch}
                      onChange={(e) => setBranch(e.target.value)}
                    />
                  )}
                </label>
              </>
            )}
          </div>

          {invalidTimes && (
            <p
              role="alert"
              className="flex items-center gap-1.5 rounded-[7px] border border-[color-mix(in_srgb,var(--color-error)_35%,transparent)] bg-[color-mix(in_srgb,var(--color-error)_8%,transparent)] px-3 py-2 text-[11px] text-[var(--color-error)]"
            >
              <AlertTriangle className="size-3.5 shrink-0" />
              Push time cannot be earlier than commit time.
            </p>
          )}

          {/* Dependency-aware preview */}
          <div className="rounded-[8px] border border-[var(--color-border-subtle)] bg-[var(--color-workspace)] p-3 text-[11px]">
            <div className="font-medium text-[var(--color-text)]">Planned job sequence</div>
            <ul className="mt-1.5 space-y-1 text-[var(--color-secondary)]">
              <li>
                1.{" "}
                {modeMeta.immediate
                  ? `Execute ${selectedDraftIds.length} commit(s) immediately on ${branch}.`
                  : `Create ${selectedDraftIds.length} commit job(s) scheduled at ${commitTime.replace("T", " ")}.`}
              </li>
              {modeMeta.needsRemote && (
                <li>
                  2.{" "}
                  {mode === "commit_now_push_now"
                    ? `Push resulting commit OID immediately to ${remoteName}/${branch} (no force-push).`
                    : `Push resulting commit OID to ${remoteName}/${branch} at ${pushTime.replace("T", " ")} (waits for commit success).`}
                </li>
              )}
              {!modeMeta.needsRemote && <li>2. Zero push jobs created (commit-only).</li>}
            </ul>
          </div>

          {modeMeta.immediate && (
            <label className="flex items-start gap-2 rounded-[7px] border border-[color-mix(in_srgb,var(--color-warning)_35%,transparent)] bg-[color-mix(in_srgb,var(--color-warning)_8%,transparent)] px-3 py-2 text-[11px] text-[var(--color-text)]">
              <input
                type="checkbox"
                checked={confirmImmediate}
                onChange={(e) => setConfirmImmediate(e.target.checked)}
                className="mt-0.5"
              />
              <span>
                I confirm executing this operation immediately against{" "}
                <strong className="font-mono">{selectedRepo?.name}</strong> (normal Git hooks and
                safety checks remain active).
              </span>
            </label>
          )}

          {error && (
            <p role="alert" className="text-[11px] text-[var(--color-error)] break-words">
              {error}
            </p>
          )}
        </div>

        <DialogFooter>
          <Button variant="ghost" size="sm" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button
            variant="primary"
            size="sm"
            disabled={!canSubmit || busy}
            onClick={() => void handleSubmit()}
          >
            {busy && <Loader2 className="size-3.5 animate-spin" />}
            {modeMeta.immediate ? "Execute now" : "Schedule delivery"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function ScheduleExistingCommitDialog({
  open,
  onOpenChange,
  repositories,
  initialRepoId,
  onCreated,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  repositories: Repository[];
  initialRepoId: number;
  onCreated: (message: string) => void;
}) {
  const [repoId, setRepoId] = useState(initialRepoId);
  const [branches, setBranches] = useState<string[]>([]);
  const [sourceBranch, setSourceBranch] = useState("main");
  const [destBranch, setDestBranch] = useState("main");
  const [remotes, setRemotes] = useState<RemoteInfo[]>([]);
  const [remoteName, setRemoteName] = useState("origin");
  const [commits, setCommits] = useState<LocalCommit[]>([]);
  const [query, setQuery] = useState("");
  const [selectedOid, setSelectedOid] = useState<string | null>(null);
  const [pushTime, setPushTime] = useState(() => defaultDateTimeLocal(30));
  const [outgoing, setOutgoing] = useState<OutgoingCommits | null>(null);
  const [confirmNow, setConfirmNow] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setRepoId(initialRepoId);
    setOutgoing(null);
    setConfirmNow(false);
    setError(null);
  }, [open, initialRepoId]);

  useEffect(() => {
    if (!open || !repoId) return;
    void api
      .listRepoBranches(repoId)
      .then((bs) => {
        setBranches(bs);
        if (bs[0]) {
          setSourceBranch(bs[0]);
          setDestBranch(bs[0]);
        }
      })
      .catch(() => setBranches([]));
    void api
      .listRemotes(repoId)
      .then((rs) => {
        setRemotes(rs);
        if (rs[0]) setRemoteName(rs[0].name);
      })
      .catch(() => setRemotes([]));
  }, [open, repoId]);

  useEffect(() => {
    if (!open || !repoId) return;
    void api
      .listLocalCommits(repoId, sourceBranch, 40)
      .then((cs) => {
        setCommits(cs);
        if (cs[0] && !cs.some((c) => c.oid === selectedOid)) setSelectedOid(cs[0].oid);
      })
      .catch(() => setCommits([]));
  }, [open, repoId, sourceBranch, selectedOid]);

  const filteredCommits = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return commits;
    return commits.filter(
      (c) =>
        c.oid.toLowerCase().includes(q) ||
        c.subject.toLowerCase().includes(q) ||
        c.author.toLowerCase().includes(q),
    );
  }, [commits, query]);

  const selectedCommit = commits.find((c) => c.oid === selectedOid) ?? null;

  const inspectOutgoing = async () => {
    if (!selectedOid || !remoteName) return;
    setError(null);
    try {
      const info = await api.inspectOutgoingCommits(repoId, remoteName, destBranch, selectedOid);
      setOutgoing(info);
    } catch (e) {
      setError(String(e));
    }
  };

  const handleSchedule = async (pushNow: boolean) => {
    if (!selectedOid || !remoteName) return;
    setBusy(true);
    setError(null);
    try {
      if (pushNow) {
        const res = await api.executePushExistingNow({
          repository_id: repoId,
          target_branch: destBranch,
          remote_name: remoteName,
          commit_oid: selectedOid,
        });
        onCreated(`Push outcome for ${selectedOid.slice(0, 7)}: ${res.outcome}. ${res.detail}`);
      } else {
        await api.scheduleExistingCommitPush({
          repository_id: repoId,
          target_branch: destBranch,
          remote_name: remoteName,
          commit_oid: selectedOid,
          scheduled_time: toUnix(pushTime),
        });
        onCreated(
          `Scheduled push of commit ${selectedOid.slice(0, 7)} to ${remoteName}/${destBranch}.`,
        );
      }
      onOpenChange(false);
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-2xl">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Send className="size-4 text-[var(--color-accent)]" />
            Push existing local commit
          </DialogTitle>
          <DialogDescription>
            Targets the exact approved full commit OID. Newer local commits on the branch will never
            be included, and GitOutbox never force-pushes.
          </DialogDescription>
        </DialogHeader>

        <div className="max-h-[65vh] space-y-3 overflow-y-auto pr-1 text-[12px]">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <label className="space-y-1">
              <span className="text-[11px] text-[var(--color-secondary)]">Repository</span>
              <select
                value={repoId}
                onChange={(e) => setRepoId(Number(e.target.value))}
                className="h-8 w-full rounded-[7px] border border-[var(--color-border)] bg-[var(--color-workspace)] px-2 text-[12px] text-[var(--color-text)]"
              >
                {repositories.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.name}
                  </option>
                ))}
              </select>
            </label>
            <label className="space-y-1">
              <span className="text-[11px] text-[var(--color-secondary)]">Source branch</span>
              <select
                value={sourceBranch}
                onChange={(e) => setSourceBranch(e.target.value)}
                className="h-8 w-full rounded-[7px] border border-[var(--color-border)] bg-[var(--color-workspace)] px-2 text-[12px] text-[var(--color-text)]"
              >
                {(branches.length > 0 ? branches : [sourceBranch]).map((b) => (
                  <option key={b} value={b}>
                    {b}
                  </option>
                ))}
              </select>
            </label>
            <label className="space-y-1">
              <span className="text-[11px] text-[var(--color-secondary)]">Remote</span>
              <select
                value={remoteName}
                onChange={(e) => setRemoteName(e.target.value)}
                className="h-8 w-full rounded-[7px] border border-[var(--color-border)] bg-[var(--color-workspace)] px-2 text-[12px] text-[var(--color-text)]"
              >
                {(remotes.length > 0 ? remotes : [{ name: "origin", sanitized_url: "" }]).map(
                  (r) => (
                    <option key={r.name} value={r.name}>
                      {r.name}
                    </option>
                  ),
                )}
              </select>
            </label>
          </div>

          <div className="relative">
            <Search className="pointer-events-none absolute top-2 left-2.5 size-3.5 text-[var(--color-tertiary)]" />
            <Input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search commits by message, author, or OID…"
              className="pl-8"
            />
          </div>

          <ul className="max-h-44 divide-y divide-[var(--color-border-subtle)] overflow-y-auto rounded-[8px] border border-[var(--color-border)] bg-[var(--color-workspace)]">
            {filteredCommits.length === 0 ? (
              <li className="px-3 py-4 text-center text-[11px] text-[var(--color-tertiary)]">
                No matching local commits.
              </li>
            ) : (
              filteredCommits.map((c) => {
                const active = c.oid === selectedOid;
                return (
                  <li key={c.oid}>
                    <button
                      type="button"
                      onClick={() => {
                        setSelectedOid(c.oid);
                        setOutgoing(null);
                      }}
                      className={cn(
                        "flex w-full items-start justify-between gap-2 px-3 py-2 text-left transition-colors",
                        active ? "bg-[var(--color-selected)]" : "hover:bg-[var(--color-hover)]",
                      )}
                    >
                      <div className="min-w-0 flex-1">
                        <div className="truncate font-medium text-[var(--color-text)]">
                          {c.subject}
                        </div>
                        <div className="font-[family-name:var(--font-mono)] text-[10px] text-[var(--color-tertiary)]">
                          {c.short_oid} · {c.author} ·{" "}
                          {new Date(c.committed_at * 1000).toLocaleString()}
                        </div>
                      </div>
                      {active && <Badge variant="info">Target</Badge>}
                    </button>
                  </li>
                );
              })
            )}
          </ul>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <label htmlFor="exist-dest-branch" className="space-y-1">
              <span className="text-[11px] text-[var(--color-secondary)]">Destination branch</span>
              <Input
                id="exist-dest-branch"
                value={destBranch}
                onChange={(e) => setDestBranch(e.target.value)}
              />
            </label>
            <label htmlFor="exist-push-time" className="space-y-1">
              <span className="text-[11px] text-[var(--color-secondary)]">Push time (local)</span>
              <Input
                id="exist-push-time"
                type="datetime-local"
                value={pushTime}
                onChange={(e) => setPushTime(e.target.value)}
              />
            </label>
          </div>

          {selectedCommit && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-[7px] border border-[var(--color-border-subtle)] bg-[var(--color-workspace)] px-3 py-2 text-[11px]">
              <span className="truncate font-[family-name:var(--font-mono)] text-[var(--color-secondary)]">
                Full OID: {selectedCommit.oid}
              </span>
              <Button
                variant="outline"
                size="sm"
                className="h-6 px-2 text-[11px]"
                onClick={() => void inspectOutgoing()}
              >
                Inspect outgoing
              </Button>
            </div>
          )}

          {outgoing && (
            <div className="space-y-1.5 rounded-[8px] border border-[color-mix(in_srgb,var(--color-warning)_35%,transparent)] bg-[var(--color-workspace)] p-3 text-[11px]">
              <div className="flex items-center justify-between">
                <span className="font-semibold text-[var(--color-text)]">
                  Outgoing commits to {outgoing.remote_name}/{outgoing.target_branch}
                </span>
                <Badge variant={outgoing.earlier_commits_included ? "warning" : "info"}>
                  {outgoing.commits.length} commit{outgoing.commits.length === 1 ? "" : "s"}
                </Badge>
              </div>
              {outgoing.note && <p className="text-[var(--color-warning)]">{outgoing.note}</p>}
              <ul className="space-y-0.5 font-[family-name:var(--font-mono)] text-[10px] text-[var(--color-secondary)]">
                {outgoing.commits.map((c) => (
                  <li key={c.oid}>
                    {c.short_oid} · {c.subject}
                  </li>
                ))}
              </ul>
            </div>
          )}

          <label className="flex items-start gap-2 text-[11px] text-[var(--color-secondary)]">
            <input
              type="checkbox"
              checked={confirmNow}
              onChange={(e) => setConfirmNow(e.target.checked)}
              className="mt-0.5"
            />
            <span>Confirm if pushing immediately right now instead of scheduling.</span>
          </label>

          {error && (
            <p role="alert" className="text-[11px] text-[var(--color-error)] break-words">
              {error}
            </p>
          )}
        </div>

        <DialogFooter className="flex-wrap gap-2">
          <Button variant="ghost" size="sm" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button
            variant="outline"
            size="sm"
            disabled={!selectedOid || !confirmNow || busy}
            onClick={() => void handleSchedule(true)}
          >
            Push now
          </Button>
          <Button
            variant="primary"
            size="sm"
            disabled={!selectedOid || busy}
            onClick={() => void handleSchedule(false)}
          >
            Schedule push
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function RecurringRuleDialog({
  open,
  onOpenChange,
  repositories,
  initialRepoId,
  editingRule,
  onSaved,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  repositories: Repository[];
  initialRepoId: number;
  editingRule: RecurringRuleWithMeta | null;
  onSaved: (message: string) => void;
}) {
  const [repoId, setRepoId] = useState(initialRepoId);
  const [name, setName] = useState("Weekday delivery window");
  const [frequency, setFrequency] = useState<"daily" | "weekdays" | "weekly" | "custom_days">(
    "weekdays",
  );
  const [customDays, setCustomDays] = useState<number[]>([1, 3, 5]);
  const [localTime, setLocalTime] = useState("09:30");
  const [startDate, setStartDate] = useState(() => defaultDate(0));
  const [endDate, setEndDate] = useState("");
  const [maxOccurrences, setMaxOccurrences] = useState("");
  const [targetBranch, setTargetBranch] = useState("main");
  const [executionMode, setExecutionMode] = useState<"commit_only" | "commit_and_push">(
    "commit_only",
  );
  const [remoteName, setRemoteName] = useState("origin");
  const [remotes, setRemotes] = useState<RemoteInfo[]>([]);
  const [preview, setPreview] = useState<ResolvedOccurrence[]>([]);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setError(null);
    setPreviewError(null);
    if (editingRule) {
      setRepoId(editingRule.repository_id);
      setName(editingRule.name);
      setFrequency(editingRule.frequency as "daily" | "weekdays" | "weekly" | "custom_days");
      setCustomDays(
        editingRule.days_of_week
          .split(",")
          .map((x) => Number(x.trim()))
          .filter((n) => n >= 1 && n <= 7),
      );
      setLocalTime(editingRule.local_time);
      setStartDate(editingRule.start_date);
      setEndDate(editingRule.end_date ?? "");
      setMaxOccurrences(editingRule.max_occurrences ? String(editingRule.max_occurrences) : "");
      setTargetBranch(editingRule.target_branch);
      setExecutionMode(editingRule.execution_mode as "commit_only" | "commit_and_push");
      setRemoteName(editingRule.remote_name ?? "origin");
    } else {
      setRepoId(initialRepoId);
      setName("Weekday delivery window");
      setFrequency("weekdays");
      setCustomDays([1, 3, 5]);
      setLocalTime("09:30");
      setStartDate(defaultDate(0));
      setEndDate("");
      setMaxOccurrences("");
      setTargetBranch("main");
      setExecutionMode("commit_only");
      setRemoteName("origin");
    }
  }, [open, editingRule, initialRepoId]);

  useEffect(() => {
    if (!open || !repoId) return;
    void api
      .listRemotes(repoId)
      .then((rs) => {
        setRemotes(rs);
        if (!editingRule && rs[0]) setRemoteName(rs[0].name);
      })
      .catch(() => setRemotes([]));
  }, [open, repoId, editingRule]);

  const inputPayload: RecurringRuleInput = useMemo(
    () => ({
      repository_id: repoId,
      name,
      frequency,
      days_of_week:
        frequency === "weekdays"
          ? "1,2,3,4,5"
          : frequency === "custom_days"
            ? customDays.join(",")
            : "1",
      local_time: localTime,
      start_date: startDate,
      end_date: endDate.trim() || null,
      max_occurrences: maxOccurrences.trim() ? Number(maxOccurrences) : null,
      target_branch: targetBranch,
      execution_mode: executionMode,
      remote_name: executionMode === "commit_and_push" ? remoteName : null,
    }),
    [
      repoId,
      name,
      frequency,
      customDays,
      localTime,
      startDate,
      endDate,
      maxOccurrences,
      targetBranch,
      executionMode,
      remoteName,
    ],
  );

  useEffect(() => {
    if (!open) return;
    const id = setTimeout(() => {
      void api
        .previewRecurringDraft(inputPayload, 6)
        .then((res) => {
          setPreview(res);
          setPreviewError(null);
        })
        .catch((e) => {
          setPreview([]);
          setPreviewError(String(e));
        });
    }, 180);
    return () => clearTimeout(id);
  }, [open, inputPayload]);

  const toggleDay = (day: number) => {
    setCustomDays((prev) =>
      prev.includes(day) ? prev.filter((d) => d !== day) : [...prev, day].sort((a, b) => a - b),
    );
  };

  const handleSave = async () => {
    setBusy(true);
    setError(null);
    try {
      if (editingRule) {
        await api.updateRecurringRule(editingRule.id, inputPayload);
        onSaved(`Updated recurring rule "${name}".`);
      } else {
        await api.createRecurringRule(inputPayload);
        onSaved(`Created recurring rule "${name}".`);
      }
      onOpenChange(false);
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-2xl">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Repeat className="size-4 text-[var(--color-accent)]" />
            {editingRule ? "Edit recurring rule" : "New recurring schedule"}
          </DialogTitle>
          <DialogDescription>
            Dispatches the oldest explicitly approved unconsumed draft on each occurrence. Never
            captures arbitrary working-tree edits or creates empty commits.
          </DialogDescription>
        </DialogHeader>

        <div className="max-h-[65vh] space-y-3 overflow-y-auto pr-1 text-[12px]">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <label htmlFor="rec-rule-name" className="space-y-1">
              <span className="text-[11px] text-[var(--color-secondary)]">Rule name</span>
              <Input id="rec-rule-name" value={name} onChange={(e) => setName(e.target.value)} />
            </label>
            <label className="space-y-1">
              <span className="text-[11px] text-[var(--color-secondary)]">Repository</span>
              <select
                value={repoId}
                disabled={Boolean(editingRule)}
                onChange={(e) => setRepoId(Number(e.target.value))}
                className="h-8 w-full rounded-[7px] border border-[var(--color-border)] bg-[var(--color-workspace)] px-2 text-[12px] text-[var(--color-text)]"
              >
                {repositories.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.name}
                  </option>
                ))}
              </select>
            </label>
            <label className="space-y-1">
              <span className="text-[11px] text-[var(--color-secondary)]">Frequency</span>
              <select
                value={frequency}
                onChange={(e) =>
                  setFrequency(e.target.value as "daily" | "weekdays" | "weekly" | "custom_days")
                }
                className="h-8 w-full rounded-[7px] border border-[var(--color-border)] bg-[var(--color-workspace)] px-2 text-[12px] text-[var(--color-text)]"
              >
                <option value="daily">Daily</option>
                <option value="weekdays">Weekdays (Mon–Fri)</option>
                <option value="weekly">Weekly (same weekday as start date)</option>
                <option value="custom_days">Custom weekdays</option>
              </select>
            </label>
            <label htmlFor="rec-local-time" className="space-y-1">
              <span className="text-[11px] text-[var(--color-secondary)]">
                Local execution time
              </span>
              <Input
                id="rec-local-time"
                type="time"
                value={localTime}
                onChange={(e) => setLocalTime(e.target.value)}
              />
            </label>
          </div>

          {frequency === "custom_days" && (
            <div className="space-y-1">
              <span className="text-[11px] text-[var(--color-secondary)]">Weekdays</span>
              <div className="flex flex-wrap gap-1.5">
                {WEEKDAY_OPTIONS.map((d) => {
                  const active = customDays.includes(d.id);
                  return (
                    <button
                      key={d.id}
                      type="button"
                      aria-label={d.label}
                      aria-pressed={active}
                      onClick={() => toggleDay(d.id)}
                      className={cn(
                        "h-8 w-9 rounded-[7px] border text-[12px] font-medium transition-colors",
                        active
                          ? "border-[var(--color-accent)] bg-[color-mix(in_srgb,var(--color-brand)_18%,transparent)] text-[var(--color-text)]"
                          : "border-[var(--color-border)] bg-[var(--color-workspace)] text-[var(--color-secondary)] hover:bg-[var(--color-hover)]",
                      )}
                    >
                      {d.short}
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <label htmlFor="rec-start-date" className="space-y-1">
              <span className="text-[11px] text-[var(--color-secondary)]">Start date</span>
              <Input
                id="rec-start-date"
                type="date"
                value={startDate}
                onChange={(e) => setStartDate(e.target.value)}
              />
            </label>
            <label htmlFor="rec-end-date" className="space-y-1">
              <span className="text-[11px] text-[var(--color-secondary)]">End date (optional)</span>
              <Input
                id="rec-end-date"
                type="date"
                value={endDate}
                onChange={(e) => setEndDate(e.target.value)}
              />
            </label>
            <label htmlFor="rec-max-occ" className="space-y-1">
              <span className="text-[11px] text-[var(--color-secondary)]">
                Occurrence limit (opt.)
              </span>
              <Input
                id="rec-max-occ"
                type="number"
                min={1}
                placeholder="Unlimited"
                value={maxOccurrences}
                onChange={(e) => setMaxOccurrences(e.target.value)}
              />
            </label>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <label htmlFor="rec-branch" className="space-y-1">
              <span className="text-[11px] text-[var(--color-secondary)]">Target branch</span>
              <Input
                id="rec-branch"
                value={targetBranch}
                onChange={(e) => setTargetBranch(e.target.value)}
              />
            </label>
            <label className="space-y-1">
              <span className="text-[11px] text-[var(--color-secondary)]">Delivery operation</span>
              <select
                value={executionMode}
                onChange={(e) =>
                  setExecutionMode(e.target.value as "commit_only" | "commit_and_push")
                }
                className="h-8 w-full rounded-[7px] border border-[var(--color-border)] bg-[var(--color-workspace)] px-2 text-[12px] text-[var(--color-text)]"
              >
                <option value="commit_only">Commit only</option>
                <option value="commit_and_push">Commit & push</option>
              </select>
            </label>
            {executionMode === "commit_and_push" && (
              <label className="space-y-1">
                <span className="text-[11px] text-[var(--color-secondary)]">Remote</span>
                <select
                  value={remoteName}
                  onChange={(e) => setRemoteName(e.target.value)}
                  className="h-8 w-full rounded-[7px] border border-[var(--color-border)] bg-[var(--color-workspace)] px-2 text-[12px] text-[var(--color-text)]"
                >
                  {(remotes.length > 0 ? remotes : [{ name: "origin", sanitized_url: "" }]).map(
                    (r) => (
                      <option key={r.name} value={r.name}>
                        {r.name}
                      </option>
                    ),
                  )}
                </select>
              </label>
            )}
          </div>

          <div className="rounded-[8px] border border-[var(--color-border-subtle)] bg-[var(--color-workspace)] p-3">
            <div className="mb-1.5 flex items-center justify-between text-[11px]">
              <span className="font-semibold text-[var(--color-text)]">
                Upcoming occurrence preview (OS local timezone)
              </span>
              <span className="text-[var(--color-tertiary)]">
                Consumes oldest approved draft first
              </span>
            </div>
            {previewError ? (
              <p className="text-[11px] text-[var(--color-error)]">{previewError}</p>
            ) : preview.length === 0 ? (
              <p className="text-[11px] text-[var(--color-tertiary)]">
                No occurrences match this configuration.
              </p>
            ) : (
              <ul className="space-y-1 font-[family-name:var(--font-mono)] text-[11px]">
                {preview.map((occ) => (
                  <li key={occ.occurrence_key} className="flex items-center justify-between gap-2">
                    <span className="text-[var(--color-text)]">
                      {occ.local_date} {occ.local_time}
                    </span>
                    {occ.dst_note ? (
                      <Badge variant="warning">{occ.dst_note.replaceAll("_", " ")}</Badge>
                    ) : (
                      <span className="text-[10px] text-[var(--color-tertiary)]">Exact local</span>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </div>

          {error && (
            <p role="alert" className="text-[11px] text-[var(--color-error)] break-words">
              {error}
            </p>
          )}
        </div>

        <DialogFooter>
          <Button variant="ghost" size="sm" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button variant="primary" size="sm" disabled={busy} onClick={() => void handleSave()}>
            {busy && <Loader2 className="size-3.5 animate-spin" />}
            {editingRule ? "Save changes" : "Create rule"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
