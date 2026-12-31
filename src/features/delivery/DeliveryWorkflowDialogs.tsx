import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  CalendarClock,
  GitCommitHorizontal,
  GitPullRequestArrow,
  Loader2,
  Repeat,
  Search,
  Send,
  X,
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
  IconButton,
  Input,
} from "../../components/ui";
import { useAppearance } from "../../design-system/themes/themeEngine";
import {
  api,
  type DeliveryJob,
  formatAppError,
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
import { formatDateTime, formatStatusLabel } from "../scheduling/scheduleUtils";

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

        <div className="max-h-[65vh] space-y-4 overflow-y-auto px-5 py-4 text-[12px]">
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
  const { timeFormat } = useAppearance();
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

        <div className="max-h-[65vh] space-y-3 overflow-y-auto px-5 py-4 text-[12px]">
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
                          {c.short_oid} · {c.author} · {formatDateTime(c.committed_at, timeFormat)}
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
  const [consumptionMode, setConsumptionMode] = useState<"fifo" | "selected">("fifo");
  const [allRepoDrafts, setAllRepoDrafts] = useState<QueueItem[]>([]);
  const [selectedDraftIds, setSelectedDraftIds] = useState<number[]>([]);
  const [draftQuery, setDraftQuery] = useState("");
  const [preview, setPreview] = useState<ResolvedOccurrence[]>([]);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setError(null);
    setPreviewError(null);
    setDraftQuery("");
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
      setConsumptionMode(editingRule.consumption_mode === "selected" ? "selected" : "fifo");
      void api
        .listRecurringRuleDrafts(editingRule.id)
        .then(setSelectedDraftIds)
        .catch(() => setSelectedDraftIds([]));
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
      setConsumptionMode("fifo");
      setSelectedDraftIds([]);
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
    void api
      .listQueueItems(repoId)
      .then(setAllRepoDrafts)
      .catch(() => setAllRepoDrafts([]));
  }, [open, repoId, editingRule]);

  const eligibleDrafts = useMemo(
    () =>
      allRepoDrafts.filter((d) => d.status === "Draft" && d.target_branch === targetBranch.trim()),
    [allRepoDrafts, targetBranch],
  );
  const excludedDraftCount = useMemo(
    () =>
      allRepoDrafts.filter((d) => d.status === "Draft" && d.target_branch !== targetBranch.trim())
        .length,
    [allRepoDrafts, targetBranch],
  );
  const filteredEligibleDrafts = useMemo(() => {
    const q = draftQuery.trim().toLowerCase();
    if (!q) return eligibleDrafts;
    return eligibleDrafts.filter(
      (d) =>
        d.title.toLowerCase().includes(q) ||
        d.commit_message.toLowerCase().includes(q) ||
        String(d.id).includes(q),
    );
  }, [eligibleDrafts, draftQuery]);

  const moveSelectedDraft = (index: number, dir: -1 | 1) => {
    setSelectedDraftIds((prev) => {
      const next = [...prev];
      const target = index + dir;
      if (target < 0 || target >= next.length) return prev;
      [next[index], next[target]] = [next[target], next[index]];
      return next;
    });
  };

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
      let savedRule: RecurringRuleWithMeta;
      if (editingRule) {
        savedRule = await api.updateRecurringRule(editingRule.id, inputPayload);
      } else {
        savedRule = await api.createRecurringRule(inputPayload);
      }
      await api.setRecurringRuleDrafts(
        savedRule.id,
        consumptionMode,
        consumptionMode === "selected" ? selectedDraftIds : [],
      );
      onSaved(
        editingRule
          ? `Updated recurring rule "${name}" (${consumptionMode === "selected" ? `${selectedDraftIds.length} selected draft${selectedDraftIds.length === 1 ? "" : "s"}` : "Automatic FIFO"}).`
          : `Created recurring rule "${name}".`,
      );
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
            {consumptionMode === "selected"
              ? "Dispatches only your explicitly selected drafts in order. Pauses safely if exhausted — never falls back to FIFO or captures arbitrary edits."
              : "Dispatches the oldest explicitly approved unconsumed draft on each occurrence. Never captures arbitrary working-tree edits or creates empty commits."}
          </DialogDescription>
        </DialogHeader>

        <div className="max-h-[65vh] space-y-3.5 overflow-y-auto px-5 py-4 text-[12px]">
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

          {/* Draft Consumption Mode (Phase 6C) */}
          <div className="space-y-2.5 rounded-[8px] border border-[var(--color-border)] bg-[var(--color-workspace)] p-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <div className="text-[12px] font-semibold text-[var(--color-text)]">
                  Draft selection mode
                </div>
                <p className="text-[11px] text-[var(--color-tertiary)]">
                  {consumptionMode === "fifo"
                    ? "Automatically consumes the oldest approved Draft on the target branch."
                    : "Strictly consumes only your ordered list below. Pauses if exhausted — never falls back to FIFO."}
                </p>
              </div>
              <fieldset className="inline-flex rounded-[7px] border border-[var(--color-border-subtle)] bg-[var(--color-surface)] p-0.5">
                <legend className="sr-only">Draft consumption mode</legend>
                <button
                  type="button"
                  aria-pressed={consumptionMode === "fifo"}
                  onClick={() => setConsumptionMode("fifo")}
                  className={cn(
                    "cursor-pointer rounded-[5px] px-2.5 py-1 text-[11px] font-medium",
                    consumptionMode === "fifo"
                      ? "bg-[var(--color-control)] text-[var(--color-text)]"
                      : "text-[var(--color-secondary)]",
                  )}
                >
                  Automatic FIFO
                </button>
                <button
                  type="button"
                  aria-pressed={consumptionMode === "selected"}
                  onClick={() => setConsumptionMode("selected")}
                  className={cn(
                    "cursor-pointer rounded-[5px] px-2.5 py-1 text-[11px] font-medium",
                    consumptionMode === "selected"
                      ? "bg-[var(--color-control)] text-[var(--color-text)]"
                      : "text-[var(--color-secondary)]",
                  )}
                >
                  Selected drafts ({selectedDraftIds.length})
                </button>
              </fieldset>
            </div>

            {consumptionMode === "selected" && (
              <div className="space-y-2 pt-1">
                <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-[var(--color-secondary)]">
                  <span>
                    {eligibleDrafts.length} eligible on{" "}
                    <code className="font-[family-name:var(--font-mono)]">{targetBranch}</code>
                    {excludedDraftCount > 0
                      ? ` · ${excludedDraftCount} excluded (other branch)`
                      : ""}
                  </span>
                </div>

                {selectedDraftIds.length === 0 ? (
                  <p className="flex items-center gap-1.5 rounded-[6px] border border-[color-mix(in_srgb,var(--color-warning)_35%,transparent)] bg-[color-mix(in_srgb,var(--color-warning)_8%,transparent)] px-2.5 py-2 text-[11px] text-[var(--color-warning)]">
                    <AlertTriangle className="size-3.5 shrink-0" />
                    No selected drafts remaining. This rule will stay paused until drafts are
                    assigned.
                  </p>
                ) : (
                  <ol className="divide-y divide-[var(--color-border-subtle)] rounded-[7px] border border-[var(--color-border)] bg-[var(--color-surface)]">
                    {selectedDraftIds.map((id, idx) => {
                      const d = allRepoDrafts.find((x) => x.id === id);
                      return (
                        <li key={id} className="flex items-center gap-2 px-2.5 py-1.5 text-[11px]">
                          <span className="w-5 shrink-0 font-[family-name:var(--font-mono)] text-[var(--color-tertiary)] tabular-nums">
                            #{idx + 1}
                          </span>
                          <div className="min-w-0 flex-1">
                            <span className="truncate font-medium text-[var(--color-text)] block">
                              {d ? d.title : `Draft #${id}`}
                            </span>
                            {d && d.status !== "Draft" && (
                              <span className="text-[10px] text-[var(--color-warning)]">
                                Status: {d.status} (will be skipped)
                              </span>
                            )}
                          </div>
                          <IconButton
                            label={`Move draft #${id} up`}
                            size="icon-sm"
                            className="size-6"
                            disabled={idx === 0}
                            onClick={() => moveSelectedDraft(idx, -1)}
                          >
                            <ArrowUp className="size-3" />
                          </IconButton>
                          <IconButton
                            label={`Move draft #${id} down`}
                            size="icon-sm"
                            className="size-6"
                            disabled={idx === selectedDraftIds.length - 1}
                            onClick={() => moveSelectedDraft(idx, 1)}
                          >
                            <ArrowDown className="size-3" />
                          </IconButton>
                          <IconButton
                            label={`Remove draft #${id} from rule`}
                            size="icon-sm"
                            className="size-6 hover:text-[var(--color-error)]"
                            onClick={() =>
                              setSelectedDraftIds((prev) => prev.filter((x) => x !== id))
                            }
                          >
                            <X className="size-3" />
                          </IconButton>
                        </li>
                      );
                    })}
                  </ol>
                )}

                <div className="relative">
                  <Search className="pointer-events-none absolute top-2 left-2.5 size-3.5 text-[var(--color-tertiary)]" />
                  <Input
                    value={draftQuery}
                    onChange={(e) => setDraftQuery(e.target.value)}
                    placeholder="Search eligible drafts to add…"
                    aria-label="Search eligible drafts"
                    className="h-8 pl-8 text-[11px]"
                  />
                </div>
                <ul className="max-h-32 divide-y divide-[var(--color-border-subtle)] overflow-y-auto rounded-[7px] border border-[var(--color-border-subtle)] bg-[var(--color-surface)]">
                  {filteredEligibleDrafts.length === 0 ? (
                    <li className="px-3 py-2 text-[11px] text-[var(--color-tertiary)]">
                      No matching eligible drafts on {targetBranch}.
                    </li>
                  ) : (
                    filteredEligibleDrafts.map((d) => {
                      const already = selectedDraftIds.includes(d.id);
                      return (
                        <li key={d.id}>
                          <button
                            type="button"
                            disabled={already}
                            onClick={() => setSelectedDraftIds((prev) => [...prev, d.id])}
                            className={cn(
                              "flex w-full items-center justify-between gap-2 px-2.5 py-1.5 text-left text-[11px]",
                              already
                                ? "opacity-55 cursor-default"
                                : "hover:bg-[var(--color-hover)] cursor-pointer",
                            )}
                          >
                            <span className="truncate text-[var(--color-text)]">{d.title}</span>
                            <Badge variant={already ? "neutral" : "info"}>
                              {already ? "Assigned" : "Add"}
                            </Badge>
                          </button>
                        </li>
                      );
                    })
                  )}
                </ul>
              </div>
            )}
          </div>

          <div className="rounded-[8px] border border-[var(--color-border-subtle)] bg-[var(--color-workspace)] p-3">
            <div className="mb-1.5 flex items-center justify-between text-[11px]">
              <span className="font-semibold text-[var(--color-text)]">
                Upcoming occurrence preview (OS local timezone)
              </span>
              <span className="text-[var(--color-tertiary)]">
                {consumptionMode === "selected"
                  ? "Consumes selected drafts in order"
                  : "Consumes oldest approved draft first"}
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

function toDateTimeLocalFromUnix(unixSecs: number | null): string {
  if (!unixSecs) return defaultDateTimeLocal(30);
  const d = new Date(unixSecs * 1000);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function RescheduleDeliveryJobDialog({
  job,
  repositoryName,
  allJobs,
  onOpenChange,
  onRescheduled,
}: {
  job: DeliveryJob | null;
  repositoryName: string;
  allJobs: DeliveryJob[];
  onOpenChange: (open: boolean) => void;
  onRescheduled: (message: string) => void;
}) {
  const { timeFormat } = useAppearance();
  const [nextTime, setNextTime] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!job) return;
    setNextTime(toDateTimeLocalFromUnix(job.scheduled_time));
    setError(null);
  }, [job]);

  const newTs = toUnix(nextTime);
  const upstreamJob = useMemo(
    () =>
      job?.depends_on_job_id ? (allJobs.find((j) => j.id === job.depends_on_job_id) ?? null) : null,
    [job, allJobs],
  );
  const downstreamJobs = useMemo(
    () => (job ? allJobs.filter((j) => j.depends_on_job_id === job.id) : []),
    [job, allJobs],
  );
  const conflicts = useMemo(() => {
    if (!job || !newTs) return [];
    const list: string[] = [];
    if (
      upstreamJob?.scheduled_time != null &&
      upstreamJob.status !== "completed" &&
      newTs < upstreamJob.scheduled_time
    ) {
      list.push(
        `Scheduled earlier than upstream ${upstreamJob.job_kind} job #${upstreamJob.id} (${formatDateTime(upstreamJob.scheduled_time, timeFormat)}).`,
      );
    }
    for (const child of downstreamJobs) {
      if (child.scheduled_time != null && child.scheduled_time < newTs) {
        list.push(
          `Scheduled later than dependent ${child.job_kind} job #${child.id} (${formatDateTime(child.scheduled_time, timeFormat)}).`,
        );
      }
    }
    for (const other of allJobs) {
      if (
        other.id !== job.id &&
        (other.status === "pending" || other.status === "waiting_dependency") &&
        other.scheduled_time != null &&
        Math.abs(other.scheduled_time - newTs) < 60
      ) {
        list.push(
          `Same-minute overlap with ${other.job_kind} job #${other.id} (${formatDateTime(other.scheduled_time, timeFormat)}).`,
        );
      }
    }
    return list;
  }, [job, newTs, upstreamJob, downstreamJobs, allJobs, timeFormat]);

  const hasOrderingViolation = useMemo(() => {
    if (!job || !newTs) return false;
    if (
      upstreamJob?.scheduled_time != null &&
      upstreamJob.status !== "completed" &&
      newTs < upstreamJob.scheduled_time
    ) {
      return true;
    }
    return false;
  }, [job, newTs, upstreamJob]);

  const isNoOp = job?.scheduled_time != null && newTs === job.scheduled_time;

  const handleConfirm = async () => {
    if (!job || !newTs || isNoOp) return;
    setBusy(true);
    setError(null);
    try {
      await api.rescheduleDeliveryJob(job.id, newTs);
      onRescheduled(
        `Rescheduled ${job.job_kind} job #${job.id} to ${formatDateTime(newTs, timeFormat)}.`,
      );
    } catch (e) {
      setError(formatAppError(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={job != null} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <CalendarClock className="size-4 text-[var(--color-accent)]" />
            Reschedule {job?.job_kind} job #{job?.id}
          </DialogTitle>
          <DialogDescription>
            Update the planned execution time while preserving dependencies and completed commits.
          </DialogDescription>
        </DialogHeader>

        {job && (
          <div className="space-y-4 px-5 py-4 text-[12px]">
            <dl className="grid grid-cols-[120px_minmax(0,1fr)] gap-y-2 rounded-[8px] border border-[var(--color-border-subtle)] bg-[var(--color-workspace)] p-3">
              <dt className="text-[var(--color-tertiary)]">Repository</dt>
              <dd className="font-medium text-[var(--color-text)]">{repositoryName}</dd>
              <dt className="text-[var(--color-tertiary)]">Branch</dt>
              <dd className="font-[family-name:var(--font-mono)] text-[var(--color-text)]">
                {job.target_branch}
                {job.remote_name ? ` → ${job.remote_name}` : ""}
              </dd>
              <dt className="text-[var(--color-tertiary)]">Current time</dt>
              <dd className="tabular-nums text-[var(--color-text)]">
                {job.scheduled_time
                  ? formatDateTime(job.scheduled_time, timeFormat)
                  : "Unscheduled"}
              </dd>
              {upstreamJob && (
                <>
                  <dt className="text-[var(--color-tertiary)]">Depends on</dt>
                  <dd className="font-[family-name:var(--font-mono)] text-[11px] text-[var(--color-secondary)]">
                    #{upstreamJob.id} ({upstreamJob.status})
                  </dd>
                </>
              )}
              {downstreamJobs.length > 0 && (
                <>
                  <dt className="text-[var(--color-tertiary)]">Unblocks</dt>
                  <dd className="font-[family-name:var(--font-mono)] text-[11px] text-[var(--color-secondary)]">
                    {downstreamJobs.map((c) => `#${c.id}`).join(", ")}
                  </dd>
                </>
              )}
            </dl>

            <label htmlFor="resched-job-time" className="block space-y-1.5">
              <span className="text-[11px] font-medium text-[var(--color-secondary)]">
                New scheduled time (local)
              </span>
              <Input
                id="resched-job-time"
                type="datetime-local"
                value={nextTime}
                onChange={(e) => setNextTime(e.target.value)}
              />
            </label>

            {conflicts.length > 0 && (
              <div
                role="alert"
                className="space-y-1 rounded-[8px] border border-[color-mix(in_srgb,var(--color-warning)_35%,transparent)] bg-[color-mix(in_srgb,var(--color-warning)_8%,transparent)] p-3 text-[11px] text-[var(--color-warning)]"
              >
                <div className="flex items-center gap-1.5 font-semibold">
                  <AlertTriangle className="size-3.5 shrink-0" />
                  Scheduling check
                </div>
                <ul className="list-disc space-y-0.5 pl-4">
                  {conflicts.map((c) => (
                    <li key={c}>{c}</li>
                  ))}
                </ul>
              </div>
            )}

            {error && (
              <p role="alert" className="text-[11px] text-[var(--color-error)] break-words">
                {error}
              </p>
            )}
          </div>
        )}

        <DialogFooter>
          <Button variant="ghost" size="sm" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button
            variant="primary"
            size="sm"
            disabled={!job || !newTs || isNoOp || hasOrderingViolation || busy}
            title={isNoOp ? "Select a different time than the current schedule." : undefined}
            onClick={() => void handleConfirm()}
          >
            {busy && <Loader2 className="size-3.5 animate-spin" />}
            Save schedule
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export interface BulkReschedulePreviewRow {
  kind: "item" | "job";
  id: number;
  label: string;
  currentTime: number | null;
  proposedTime: number;
  eligible: boolean;
  unchanged?: boolean;
  reason?: string;
}

function readableJobStatus(status: string): string {
  switch (status) {
    case "waiting_dependency":
      return "Waiting on commit";
    case "uncertain":
      return "Needs remote check";
    case "pending":
      return "Scheduled";
    case "running":
      return "Running";
    case "paused":
      return "Paused";
    case "completed":
      return "Completed";
    case "cancelled":
      return "Cancelled";
    default:
      return status.replaceAll("_", " ");
  }
}

export function computeBulkReschedulePlan(
  items: QueueItem[],
  jobs: DeliveryJob[],
  anchorStartTs: number,
  preserveSpacing: boolean,
  intervalMins = 15,
): {
  rows: BulkReschedulePreviewRow[];
  eligibleItems: { id: number; scheduled_time: number }[];
  eligibleJobs: { id: number; scheduled_time: number }[];
  excluded: BulkReschedulePreviewRow[];
  unchanged: BulkReschedulePreviewRow[];
  isNoOp: boolean;
} {
  const rows: BulkReschedulePreviewRow[] = [];
  const stepSecs = Math.max(1, intervalMins) * 60;

  const eligibleSource: { kind: "item" | "job"; id: number; label: string; time: number | null }[] =
    [];

  for (const item of items) {
    if (item.status === "Scheduled" || item.status === "Paused") {
      eligibleSource.push({
        kind: "item",
        id: item.id,
        label: item.title,
        time: item.scheduled_time,
      });
    } else {
      const reason =
        item.status === "Running" ||
        item.status === "Validating" ||
        item.status === "Staging" ||
        item.status === "Committing" ||
        item.status === "Pushing"
          ? "Currently executing — cannot bulk reschedule."
          : item.status === "Completed" || item.status === "Delivered"
            ? "Already completed — cannot reschedule."
            : item.status === "PushPending"
              ? "Commit already exists locally (Push pending) — verify remote state before rescheduling."
              : `Status "${formatStatusLabel(item.status)}" is not eligible for bulk rescheduling.`;
      rows.push({
        kind: "item",
        id: item.id,
        label: item.title,
        currentTime: item.scheduled_time,
        proposedTime: anchorStartTs,
        eligible: false,
        reason,
      });
    }
  }

  for (const job of jobs) {
    if (
      job.status === "pending" ||
      job.status === "waiting_dependency" ||
      job.status === "paused"
    ) {
      eligibleSource.push({
        kind: "job",
        id: job.id,
        label: `${job.job_kind} job #${job.id} (${job.target_branch})`,
        time: job.scheduled_time,
      });
    } else {
      rows.push({
        kind: "job",
        id: job.id,
        label: `${job.job_kind} job #${job.id} (${job.target_branch})`,
        currentTime: job.scheduled_time,
        proposedTime: anchorStartTs,
        eligible: false,
        reason: `Job status "${readableJobStatus(job.status)}" is not eligible for bulk rescheduling.`,
      });
    }
  }

  eligibleSource.sort((a, b) => (a.time ?? 0) - (b.time ?? 0) || a.id - b.id);
  const firstKnownTime = eligibleSource.find((e) => e.time != null)?.time ?? null;

  const eligibleItems: { id: number; scheduled_time: number }[] = [];
  const eligibleJobs: { id: number; scheduled_time: number }[] = [];
  const proposedJobMap = new Map<number, number>();

  eligibleSource.forEach((entry, idx) => {
    const proposed =
      preserveSpacing && firstKnownTime != null && entry.time != null
        ? anchorStartTs + (entry.time - firstKnownTime)
        : anchorStartTs + idx * stepSecs;
    if (entry.kind === "job") proposedJobMap.set(entry.id, proposed);
    const sameMinute =
      entry.time != null && Math.floor(entry.time / 60) === Math.floor(proposed / 60);
    rows.push({
      kind: entry.kind,
      id: entry.id,
      label: entry.label,
      currentTime: entry.time,
      proposedTime: proposed,
      eligible: true,
      unchanged: sameMinute,
    });
  });

  // Check dependency ordering for eligible jobs
  const finalRows = rows.map((row) => {
    if (!row.eligible || row.kind !== "job") return row;
    const job = jobs.find((j) => j.id === row.id);
    if (!job?.depends_on_job_id) return row;
    const up = jobs.find((j) => j.id === job.depends_on_job_id);
    if (!up || up.status === "completed") return row;
    const upTime = proposedJobMap.get(up.id) ?? up.scheduled_time;
    if (upTime != null && row.proposedTime < upTime) {
      return {
        ...row,
        eligible: false,
        unchanged: false,
        reason: `Proposed time precedes uncompleted dependency job #${up.id}.`,
      };
    }
    return row;
  });

  for (const r of finalRows) {
    if (!r.eligible || r.unchanged) continue;
    if (r.kind === "item") eligibleItems.push({ id: r.id, scheduled_time: r.proposedTime });
    else eligibleJobs.push({ id: r.id, scheduled_time: r.proposedTime });
  }

  const excluded = finalRows.filter((r) => !r.eligible);
  const unchanged = finalRows.filter((r) => r.eligible && r.unchanged);
  const isNoOp = eligibleItems.length + eligibleJobs.length === 0;

  return { rows: finalRows, eligibleItems, eligibleJobs, excluded, unchanged, isNoOp };
}

export function BulkRescheduleDialog({
  open,
  onOpenChange,
  items,
  jobs,
  onApplied,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  items: QueueItem[];
  jobs: DeliveryJob[];
  onApplied: (message: string) => void;
}) {
  const { timeFormat } = useAppearance();
  const [startLocal, setStartLocal] = useState(() => defaultDateTimeLocal(60));
  const [preserveSpacing, setPreserveSpacing] = useState(true);
  const [intervalMins, setIntervalMins] = useState(15);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setStartLocal(defaultDateTimeLocal(60));
    setPreserveSpacing(true);
    setIntervalMins(15);
    setError(null);
  }, [open]);

  const startTs = toUnix(startLocal);
  const plan = useMemo(
    () =>
      startTs != null
        ? computeBulkReschedulePlan(items, jobs, startTs, preserveSpacing, intervalMins)
        : null,
    [items, jobs, startTs, preserveSpacing, intervalMins],
  );

  const totalSelected = items.length + jobs.length;
  const eligibleCount = (plan?.eligibleItems.length ?? 0) + (plan?.eligibleJobs.length ?? 0);

  const handleApply = async () => {
    if (!plan || plan.isNoOp) return;
    setBusy(true);
    setError(null);
    try {
      const res = await api.bulkRescheduleDeliveries(plan.eligibleItems, plan.eligibleJobs);
      const updated = res.updated_items.length + res.updated_jobs.length;
      const skipNote =
        res.skipped.length > 0
          ? ` (${res.skipped.length} skipped: ${res.skipped.map((s) => `#${s.id} ${s.reason}`).join("; ")})`
          : "";
      onApplied(`Rescheduled ${updated} delivery operation${updated === 1 ? "" : "s"}${skipNote}.`);
      onOpenChange(false);
    } catch (e) {
      setError(formatAppError(e));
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
            Bulk reschedule deliveries
          </DialogTitle>
          <DialogDescription>
            Shift eligible scheduled deliveries and independent jobs. Completed, executing, and
            uncertain operations are always excluded.
          </DialogDescription>
        </DialogHeader>

        <div className="max-h-[65vh] space-y-4 overflow-y-auto px-5 py-4 text-[12px]">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <label htmlFor="bulk-resched-start" className="space-y-1">
              <span className="text-[11px] font-medium text-[var(--color-secondary)]">
                New start time (local)
              </span>
              <Input
                id="bulk-resched-start"
                type="datetime-local"
                value={startLocal}
                onChange={(e) => setStartLocal(e.target.value)}
              />
            </label>
            <div className="space-y-1">
              <span className="text-[11px] font-medium text-[var(--color-secondary)]">
                Spacing mode
              </span>
              <div className="flex items-center gap-2 pt-1">
                <label className="inline-flex cursor-pointer items-center gap-1.5 text-[11px] text-[var(--color-text)]">
                  <input
                    type="checkbox"
                    checked={preserveSpacing}
                    onChange={(e) => setPreserveSpacing(e.target.checked)}
                  />
                  Preserve relative spacing
                </label>
                {!preserveSpacing && (
                  <Input
                    type="number"
                    min={1}
                    max={1440}
                    aria-label="Interval minutes"
                    value={intervalMins}
                    onChange={(e) => setIntervalMins(Math.max(1, Number(e.target.value) || 15))}
                    className="h-7 w-20 text-[11px]"
                  />
                )}
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-3 rounded-[8px] border border-[var(--color-border-subtle)] bg-[var(--color-workspace)] px-3 py-2 text-[11px] tabular-nums">
            <span>
              Selected: <strong>{totalSelected}</strong>
            </span>
            <span className="text-[var(--color-success)]">
              Updating: <strong>{eligibleCount}</strong>
            </span>
            {(plan?.unchanged.length ?? 0) > 0 && (
              <span className="text-[var(--color-secondary)]">
                Unchanged: <strong>{plan?.unchanged.length ?? 0}</strong>
              </span>
            )}
            <span className="text-[var(--color-warning)]">
              Excluded: <strong>{plan?.excluded.length ?? 0}</strong>
            </span>
          </div>

          {plan && plan.rows.length > 0 && (
            <ul className="divide-y divide-[var(--color-border-subtle)] rounded-[8px] border border-[var(--color-border)] bg-[var(--color-workspace)]">
              {plan.rows.map((row) => (
                <li key={`${row.kind}-${row.id}`} className="space-y-1 px-3 py-2 text-[11px]">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-medium text-[var(--color-text)]">{row.label}</span>
                    <Badge variant={!row.eligible ? "warning" : row.unchanged ? "neutral" : "info"}>
                      {!row.eligible ? "Excluded" : row.unchanged ? "Unchanged" : "Will reschedule"}
                    </Badge>
                  </div>
                  {row.eligible ? (
                    <div className="font-[family-name:var(--font-mono)] text-[10px] text-[var(--color-secondary)] tabular-nums">
                      {row.currentTime
                        ? formatDateTime(row.currentTime, timeFormat)
                        : "Unscheduled"}{" "}
                      →{" "}
                      <span
                        className={
                          row.unchanged
                            ? "text-[var(--color-tertiary)]"
                            : "text-[var(--color-accent)]"
                        }
                      >
                        {formatDateTime(row.proposedTime, timeFormat)}
                        {row.unchanged ? " (no change)" : ""}
                      </span>
                    </div>
                  ) : (
                    <p className="break-words whitespace-normal text-[var(--color-warning)]">
                      {row.reason}
                    </p>
                  )}
                </li>
              ))}
            </ul>
          )}

          {error && (
            <p role="alert" className="break-words text-[11px] text-[var(--color-error)]">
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
            disabled={!plan || plan.isNoOp || busy}
            title={
              plan?.isNoOp
                ? "Select at least one eligible delivery and choose a different time."
                : undefined
            }
            onClick={() => void handleApply()}
          >
            {busy && <Loader2 className="size-3.5 animate-spin" />}
            Reschedule {eligibleCount} eligible
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
