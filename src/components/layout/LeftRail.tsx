import {
  Check,
  Copy,
  Files,
  FolderGit2,
  FolderOpen,
  HelpCircle,
  History,
  Inbox,
  MoreHorizontal,
  PanelLeftClose,
  PanelLeftOpen,
  Plus,
  RefreshCw,
  Settings2,
  Trash2,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { BrandMark } from "../../design-system/icons/BrandMark";
import { KEYBOARD_SHORTCUTS } from "../../features/shortcuts/shortcuts";
import type { Repository } from "../../lib/ipc";
import { cn } from "../../lib/utils";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  IconButton,
  KeyboardShortcut,
  Popover,
  PopoverContent,
  PopoverTrigger,
  SearchInput,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "../ui";

export type GlobalView = "outbox" | "activity" | "templates" | "settings";

const PRIMARY_NAV: { id: GlobalView; label: string; shortcut: string; icon: typeof Inbox }[] = [
  { id: "outbox", label: "Outbox", shortcut: "Ctrl+1", icon: Inbox },
  { id: "activity", label: "Activity", shortcut: "Ctrl+2", icon: History },
  { id: "templates", label: "Templates", shortcut: "Ctrl+3", icon: Files },
];

const SHORTCUTS_LIST = KEYBOARD_SHORTCUTS;

export interface RepoBadgeCounts {
  pending: number;
  attention: number;
}

function buildCollapsedMonograms(repositories: Repository[]): Map<number, string> {
  const raw = new Map<number, string>();
  const counts = new Map<string, number>();

  for (const repo of repositories) {
    const parts = repo.name
      .replace(/[^a-zA-Z0-9]+/g, " ")
      .trim()
      .split(/\s+/)
      .filter(Boolean);
    const code =
      parts.length >= 2
        ? `${parts[0][0]}${parts[1][0]}`.toUpperCase()
        : (parts[0] ?? repo.name).slice(0, 2).toUpperCase() || "R";
    raw.set(repo.id, code);
    counts.set(code, (counts.get(code) ?? 0) + 1);
  }

  const seen = new Map<string, number>();
  const out = new Map<number, string>();
  for (const repo of repositories) {
    const code = raw.get(repo.id) ?? "R";
    if ((counts.get(code) ?? 0) > 1) {
      const idx = (seen.get(code) ?? 0) + 1;
      seen.set(code, idx);
      out.set(repo.id, `${code[0]}${idx}`);
    } else {
      out.set(repo.id, code);
    }
  }
  return out;
}

export function LeftRail({
  view,
  repoId,
  repositories,
  collapsed = false,
  onToggleCollapse,
  outboxPendingCount = 0,
  outboxAttentionCount = 0,
  repoCounts,
  repoSearchInputRef,
  onSelectView,
  onSelectRepo,
  onAddRepo,
  onRefreshRepo,
  onOpenInExplorer,
  onRemoveRepo,
  onReplayOnboarding,
}: {
  view: GlobalView | "repo";
  repoId: number | null;
  repositories: Repository[];
  collapsed?: boolean;
  onToggleCollapse?: () => void;
  outboxPendingCount?: number;
  outboxAttentionCount?: number;
  repoCounts?: Map<number, RepoBadgeCounts>;
  repoSearchInputRef?: React.RefObject<HTMLInputElement | null>;
  onSelectView: (v: GlobalView) => void;
  onSelectRepo: (id: number) => void;
  onAddRepo: () => void;
  onRefreshRepo: (id: number) => void;
  onOpenInExplorer: (path: string) => void;
  onRemoveRepo: (id: number, name: string) => void;
  onReplayOnboarding?: () => void;
}) {
  const [repoQuery, setRepoQuery] = useState("");
  const [copiedId, setCopiedId] = useState<number | null>(null);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    };
  }, []);

  const filteredRepos = useMemo(() => {
    const q = repoQuery.trim().toLowerCase();
    if (!q) return repositories;
    return repositories.filter(
      (r) => r.name.toLowerCase().includes(q) || r.path.toLowerCase().includes(q),
    );
  }, [repositories, repoQuery]);

  const monograms = useMemo(() => buildCollapsedMonograms(repositories), [repositories]);

  const handleCopyPath = (repo: Repository) => {
    navigator.clipboard?.writeText(repo.path).catch(() => {});
    setCopiedId(repo.id);
    if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    copyTimerRef.current = setTimeout(() => setCopiedId(null), 1500);
  };

  return (
    <nav
      aria-label="Primary navigation"
      className="nav-ambient flex h-full w-full flex-col bg-[var(--color-sidebar)] select-none overflow-hidden"
    >
      {/* Brand Header */}
      <div
        className={cn(
          "flex h-[var(--shell-header-height)] shrink-0 items-center",
          collapsed ? "justify-center px-1.5" : "justify-between px-4",
        )}
      >
        {!collapsed ? (
          <>
            <BrandMark size={22} />
            {onToggleCollapse && (
              <Tooltip>
                <TooltipTrigger asChild>
                  <IconButton
                    label="Collapse sidebar"
                    size="icon-sm"
                    onClick={onToggleCollapse}
                    className="border border-[var(--color-border-subtle)] bg-[var(--color-sidebar-secondary)] hover:bg-[var(--color-hover)]"
                  >
                    <PanelLeftClose aria-hidden="true" strokeWidth={1.75} />
                  </IconButton>
                </TooltipTrigger>
                <TooltipContent side="right" className="inline-flex items-center gap-2">
                  <span>Collapse sidebar</span>
                  <KeyboardShortcut keys="Ctrl+B" />
                </TooltipContent>
              </Tooltip>
            )}
          </>
        ) : (
          <Tooltip>
            <TooltipTrigger asChild>
              <button
                type="button"
                aria-label="Expand sidebar"
                onClick={onToggleCollapse}
                className="group inline-flex size-9 items-center justify-center rounded-[var(--radius-control)] border border-transparent hover:border-[var(--color-border)] hover:bg-[var(--color-hover)] transition-colors duration-[var(--duration-120)] cursor-pointer"
              >
                <span className="group-hover:hidden">
                  <BrandMark collapsed size={22} />
                </span>
                <PanelLeftOpen
                  className="hidden size-[18px] text-[var(--color-text)] group-hover:block"
                  strokeWidth={1.75}
                  aria-hidden="true"
                />
              </button>
            </TooltipTrigger>
            <TooltipContent side="right" className="inline-flex items-center gap-2">
              <span>Expand sidebar</span>
              <KeyboardShortcut keys="Ctrl+B" />
            </TooltipContent>
          </Tooltip>
        )}
      </div>

      {/* Primary Workspace Navigation */}
      <div className={cn("flex shrink-0 flex-col gap-1 pt-2", collapsed ? "px-2" : "px-3")}>
        {!collapsed && (
          <div className="px-2 pb-1 text-[11px] font-medium uppercase tracking-[0.06em] text-[var(--color-tertiary)]">
            Workspace
          </div>
        )}
        {PRIMARY_NAV.map(({ id, label, shortcut, icon: Icon }) => {
          const active = view === id;
          const badge =
            id === "outbox"
              ? outboxAttentionCount > 0
                ? { value: outboxAttentionCount, warn: true }
                : outboxPendingCount > 0
                  ? { value: outboxPendingCount, warn: false }
                  : null
              : null;

          return (
            <NavButton
              key={id}
              active={active}
              collapsed={collapsed}
              label={label}
              shortcut={shortcut}
              badge={badge}
              icon={<Icon className="size-[18px] shrink-0" strokeWidth={1.75} aria-hidden="true" />}
              onClick={() => onSelectView(id)}
            />
          );
        })}
      </div>

      {/* Repositories Section */}
      {!collapsed ? (
        <div className="mt-5 flex shrink-0 items-center justify-between px-5 pb-1.5">
          <span className="text-[11px] font-medium uppercase tracking-[0.06em] text-[var(--color-tertiary)]">
            Repositories
          </span>
          <Tooltip>
            <TooltipTrigger asChild>
              <IconButton label="Add repository" size="icon-sm" onClick={onAddRepo}>
                <Plus aria-hidden="true" strokeWidth={1.75} />
              </IconButton>
            </TooltipTrigger>
            <TooltipContent side="right">Add local repository</TooltipContent>
          </Tooltip>
        </div>
      ) : (
        <div className="my-3 flex shrink-0 justify-center px-2">
          <div className="h-px w-6 bg-[var(--color-border-subtle)]" />
        </div>
      )}

      {/* Repository Search */}
      {!collapsed && repositories.length > 0 && (
        <div className="shrink-0 px-3 pb-2">
          <SearchInput
            ref={repoSearchInputRef}
            value={repoQuery}
            onChange={(e) => setRepoQuery(e.target.value)}
            onClear={() => setRepoQuery("")}
            placeholder="Find repository…"
            aria-label="Find repository"
            className="h-8 border-[var(--color-border-subtle)] bg-[var(--color-workspace)] text-[13px]"
          />
        </div>
      )}

      {/* Scrollable Repository List */}
      <div
        className={cn(
          "flex min-h-0 flex-1 flex-col gap-1 overflow-y-auto pb-3",
          collapsed ? "px-2" : "px-3",
        )}
      >
        {!collapsed && repositories.length === 0 && (
          <div className="rounded-[var(--radius-control)] border border-dashed border-[var(--color-border)] bg-[var(--color-workspace)] px-3 py-3 text-[12px] text-[var(--color-secondary)]">
            No repositories added yet.
          </div>
        )}
        {!collapsed && repositories.length > 0 && filteredRepos.length === 0 && (
          <div className="px-2 py-3 text-[12px] text-[var(--color-secondary)]">
            No matches for “{repoQuery}”
          </div>
        )}

        {filteredRepos.map((repo) => {
          const active = view === "repo" && repoId === repo.id;
          const counts = repoCounts?.get(repo.id);
          const hasAttention = (counts?.attention ?? 0) > 0;
          const pending = counts?.pending ?? 0;
          const initials = monograms.get(repo.id) ?? "R";

          const repoBadge = hasAttention
            ? { value: counts?.attention ?? 0, warn: true }
            : pending > 0
              ? { value: pending, warn: false }
              : null;

          const menuActions = (
            <>
              <DropdownMenuItem onSelect={() => onOpenInExplorer(repo.path)}>
                <FolderOpen aria-hidden="true" />
                <span>Open in Explorer</span>
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => handleCopyPath(repo)}>
                {copiedId === repo.id ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}
                <span>{copiedId === repo.id ? "Path copied" : "Copy path"}</span>
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => onRefreshRepo(repo.id)}>
                <RefreshCw aria-hidden="true" />
                <span>Refresh status</span>
              </DropdownMenuItem>
            </>
          );

          return (
            <ContextMenu key={repo.id}>
              <ContextMenuTrigger asChild>
                <div className="group relative flex items-center">
                  <NavButton
                    active={active}
                    collapsed={collapsed}
                    label={repo.name}
                    title={repo.path}
                    badge={repoBadge}
                    icon={
                      collapsed ? (
                        <span
                          aria-hidden="true"
                          className={cn(
                            "inline-flex size-7 shrink-0 items-center justify-center rounded-[7px] border font-[family-name:var(--font-mono)] text-[10px] font-semibold tracking-tight transition-colors duration-[var(--duration-120)]",
                            active
                              ? "border-[var(--active-nav-border)] bg-[color-mix(in_srgb,var(--color-brand)_20%,var(--color-elevated))] text-[var(--color-text)]"
                              : "border-[var(--color-border)] bg-[var(--color-sidebar-secondary)] text-[var(--color-secondary)] group-hover:border-[var(--color-border-strong)] group-hover:text-[var(--color-text)]",
                          )}
                        >
                          {initials}
                        </span>
                      ) : (
                        <FolderGit2
                          className={cn(
                            "size-[16px] shrink-0 transition-colors duration-[var(--duration-120)]",
                            active
                              ? "text-[var(--color-accent)]"
                              : "text-[var(--color-tertiary)] group-hover:text-[var(--color-secondary)]",
                          )}
                          strokeWidth={1.75}
                          aria-hidden="true"
                        />
                      )
                    }
                    onClick={() => onSelectRepo(repo.id)}
                    className={!collapsed ? "pr-8" : undefined}
                  />

                  {!collapsed && (
                    <DropdownMenu>
                      <DropdownMenuTrigger asChild>
                        <button
                          type="button"
                          aria-label={`Options for ${repo.name}`}
                          className="absolute right-1.5 inline-flex size-6 items-center justify-center rounded-[var(--radius-indicator)] text-[var(--color-secondary)] opacity-0 transition-opacity duration-[var(--duration-120)] hover:bg-[var(--color-hover)] hover:text-[var(--color-text)] focus-visible:opacity-100 group-hover:opacity-100 group-focus-within:opacity-100 data-[state=open]:opacity-100 cursor-pointer"
                        >
                          <MoreHorizontal className="size-3.5" aria-hidden="true" />
                        </button>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="start" side="right">
                        {menuActions}
                        <DropdownMenuSeparator />
                        <DropdownMenuItem
                          destructive
                          onSelect={() => onRemoveRepo(repo.id, repo.name)}
                        >
                          <Trash2 aria-hidden="true" />
                          <span>Remove repository</span>
                        </DropdownMenuItem>
                      </DropdownMenuContent>
                    </DropdownMenu>
                  )}
                </div>
              </ContextMenuTrigger>

              <ContextMenuContent>
                <ContextMenuItem onSelect={() => onOpenInExplorer(repo.path)}>
                  <FolderOpen aria-hidden="true" />
                  <span>Open in Explorer</span>
                </ContextMenuItem>
                <ContextMenuItem onSelect={() => handleCopyPath(repo)}>
                  {copiedId === repo.id ? (
                    <Check aria-hidden="true" />
                  ) : (
                    <Copy aria-hidden="true" />
                  )}
                  <span>{copiedId === repo.id ? "Path copied" : "Copy path"}</span>
                </ContextMenuItem>
                <ContextMenuItem onSelect={() => onRefreshRepo(repo.id)}>
                  <RefreshCw aria-hidden="true" />
                  <span>Refresh status</span>
                </ContextMenuItem>
                <ContextMenuSeparator />
                <ContextMenuItem destructive onSelect={() => onRemoveRepo(repo.id, repo.name)}>
                  <Trash2 aria-hidden="true" />
                  <span>Remove repository</span>
                </ContextMenuItem>
              </ContextMenuContent>
            </ContextMenu>
          );
        })}

        {collapsed && (
          <Tooltip>
            <TooltipTrigger asChild>
              <button
                type="button"
                aria-label="Add repository"
                onClick={onAddRepo}
                className="mt-1 inline-flex h-[var(--size-sidebar-row)] w-full items-center justify-center rounded-[var(--radius-control)] border border-dashed border-[var(--color-border)] text-[var(--color-secondary)] hover:border-[var(--color-border-strong)] hover:bg-[var(--color-hover)] hover:text-[var(--color-text)] cursor-pointer"
              >
                <Plus className="size-4" strokeWidth={1.75} aria-hidden="true" />
              </button>
            </TooltipTrigger>
            <TooltipContent side="right">Add repository</TooltipContent>
          </Tooltip>
        )}
      </div>

      {/* Bottom Utilities */}
      <div
        className={cn(
          "flex shrink-0 flex-col gap-1 border-t border-[var(--color-border-subtle)] py-2.5",
          collapsed ? "px-2" : "px-3",
        )}
      >
        <Popover>
          <Tooltip>
            <TooltipTrigger asChild>
              <PopoverTrigger asChild>
                <button
                  type="button"
                  aria-label="Keyboard shortcuts and help"
                  className={cn(
                    "relative flex h-[var(--size-sidebar-row)] w-full items-center rounded-[var(--radius-control)] border border-transparent text-[14px] font-medium text-[var(--color-secondary)] transition-colors duration-[var(--duration-120)] hover:bg-[var(--color-hover)] hover:text-[var(--color-text)] cursor-pointer",
                    collapsed ? "justify-center px-0" : "gap-2.5 px-2.5 text-left",
                  )}
                >
                  <HelpCircle
                    className="size-[18px] shrink-0"
                    strokeWidth={1.75}
                    aria-hidden="true"
                  />
                  {!collapsed && <span className="truncate">Help</span>}
                </button>
              </PopoverTrigger>
            </TooltipTrigger>
            {collapsed && <TooltipContent side="right">Help & shortcuts</TooltipContent>}
          </Tooltip>
          <PopoverContent side="right" align="end" className="w-72 p-3.5">
            <div className="mb-2.5 text-[13px] font-semibold text-[var(--color-text)]">
              Keyboard shortcuts
            </div>
            <ul className="flex flex-col gap-2">
              {SHORTCUTS_LIST.map((s) => (
                <li
                  key={s.keys}
                  className="flex items-center justify-between gap-2 text-[12px] text-[var(--color-secondary)]"
                >
                  <span>{s.label}</span>
                  <KeyboardShortcut keys={s.keys} />
                </li>
              ))}
            </ul>
            <p className="mt-3 border-t border-[var(--color-border-subtle)] pt-2.5 text-[12px] leading-4 text-[var(--color-secondary)]">
              GitOutbox runs locally with your Git CLI. No remote telemetry or accounts.
            </p>
            {onReplayOnboarding && (
              <button
                type="button"
                onClick={onReplayOnboarding}
                className="mt-2 w-full cursor-pointer rounded-[var(--radius-control)] border border-[var(--color-border)] bg-[var(--color-surface)] px-2.5 py-1.5 text-center text-[12px] font-medium text-[var(--color-text)] transition-colors hover:bg-[var(--color-hover)]"
              >
                Open setup guide
              </button>
            )}
          </PopoverContent>
        </Popover>

        <NavButton
          active={view === "settings"}
          collapsed={collapsed}
          label="Settings"
          shortcut="Ctrl+,"
          icon={
            <Settings2 className="size-[18px] shrink-0" strokeWidth={1.75} aria-hidden="true" />
          }
          onClick={() => onSelectView("settings")}
        />
      </div>
    </nav>
  );
}

function NavButton({
  icon,
  label,
  title,
  shortcut,
  active = false,
  collapsed = false,
  badge = null,
  onClick,
  className,
}: {
  icon: React.ReactNode;
  label: string;
  title?: string;
  shortcut?: string;
  active?: boolean;
  collapsed?: boolean;
  badge?: { value: number; warn: boolean } | null;
  onClick: () => void;
  className?: string;
}) {
  const button = (
    <button
      type="button"
      onClick={onClick}
      aria-label={label}
      aria-current={active ? "page" : undefined}
      title={collapsed ? undefined : title}
      className={cn(
        "relative flex h-[var(--size-sidebar-row)] w-full items-center rounded-[var(--radius-control)] border text-[14px] leading-5 font-medium transition-[background-color,border-color,color,box-shadow,transform] duration-[var(--motion-hover)] ease-[var(--ease-standard)] active:duration-[var(--motion-press)] active:scale-[0.99] cursor-pointer",
        collapsed ? "justify-center px-0" : "gap-2.5 px-2.5 text-left",
        active
          ? "nav-active-pill text-[var(--color-text)]"
          : "border-transparent text-[var(--color-secondary)] hover:bg-[var(--color-hover)] hover:text-[var(--color-text)]",
        className,
      )}
    >
      <span className={cn("relative shrink-0", active && "text-[var(--color-accent)]")}>
        {icon}
        {collapsed && badge && badge.value > 0 && (
          <span
            aria-hidden="true"
            className={cn(
              "absolute -right-1 -top-1 size-2 rounded-full border border-[var(--color-sidebar)]",
              badge.warn ? "bg-[var(--color-warning)]" : "bg-[var(--color-brand)]",
            )}
          />
        )}
      </span>
      {!collapsed && (
        <>
          <span className="min-w-0 flex-1 truncate">{label}</span>
          {badge && badge.value > 0 && (
            <span
              className={cn(
                "shrink-0 rounded-[var(--radius-badge)] px-1.5 py-0.5 text-[11px] leading-3 font-medium tabular-nums",
                badge.warn
                  ? "bg-[color-mix(in_srgb,var(--color-warning)_18%,transparent)] text-[var(--color-warning)]"
                  : active
                    ? "bg-[color-mix(in_srgb,var(--color-text)_12%,transparent)] text-[var(--color-text)]"
                    : "bg-[var(--color-elevated)] text-[var(--color-secondary)]",
              )}
            >
              {badge.value}
            </span>
          )}
        </>
      )}
    </button>
  );

  if (!collapsed) return button;

  return (
    <Tooltip>
      <TooltipTrigger asChild>{button}</TooltipTrigger>
      <TooltipContent side="right" className="inline-flex items-center gap-2">
        <span>{label}</span>
        {badge && badge.value > 0 && (
          <span className="text-[11px] text-[var(--color-secondary)] tabular-nums">
            ({badge.value})
          </span>
        )}
        {shortcut && <KeyboardShortcut keys={shortcut} />}
      </TooltipContent>
    </Tooltip>
  );
}
