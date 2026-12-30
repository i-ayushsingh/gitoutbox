import {
  CheckCircle2,
  Files,
  FolderGit2,
  History,
  Inbox,
  Monitor,
  Moon,
  Pause,
  Play,
  Plus,
  RefreshCw,
  Search,
  Settings2,
  Sparkles,
  Sun,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { type ThemeChoice, useAppearance } from "../../design-system/themes/themeEngine";
import type { Repository } from "../../lib/ipc";
import { cn } from "../../lib/utils";
import { Dialog, DialogContent, DialogTitle, KeyboardShortcut } from "../ui";

export interface CommandItem {
  id: string;
  group: "Navigation" | "Repositories" | "Delivery" | "Appearance" | "Help";
  label: string;
  subtitle?: string;
  shortcut?: string;
  keywords?: string;
  icon: typeof Inbox;
  onSelect: () => void;
}

export function CommandPalette({
  open,
  onOpenChange,
  repositories,
  schedulerPaused,
  onSelectView,
  onSelectRepo,
  onAddRepo,
  onToggleScheduler,
  onRefreshAll,
  onReplayOnboarding,
  onOpenSettingsTab,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  repositories: Repository[];
  schedulerPaused: boolean;
  onSelectView: (view: "outbox" | "activity" | "templates" | "settings") => void;
  onSelectRepo: (repoId: number) => void;
  onAddRepo: () => void;
  onToggleScheduler: () => void;
  onRefreshAll: () => void;
  onReplayOnboarding: () => void;
  onOpenSettingsTab?: (tab: "appearance" | "scheduling" | "shortcuts" | "safety") => void;
}) {
  const { setTheme } = useAppearance();
  const [query, setQuery] = useState("");
  const [activeIndex, setActiveIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (open) {
      setQuery("");
      setActiveIndex(0);
      requestAnimationFrame(() => inputRef.current?.focus());
    }
  }, [open]);

  const commands = useMemo<CommandItem[]>(() => {
    const items: CommandItem[] = [
      {
        id: "nav-outbox",
        group: "Navigation",
        label: "Go to Outbox",
        shortcut: "Ctrl+1",
        keywords: "schedule timeline calendar queue",
        icon: Inbox,
        onSelect: () => onSelectView("outbox"),
      },
      {
        id: "nav-activity",
        group: "Navigation",
        label: "Go to Activity",
        shortcut: "Ctrl+2",
        keywords: "history logs events",
        icon: History,
        onSelect: () => onSelectView("activity"),
      },
      {
        id: "nav-templates",
        group: "Navigation",
        label: "Go to Templates",
        shortcut: "Ctrl+3",
        keywords: "commit message template",
        icon: Files,
        onSelect: () => onSelectView("templates"),
      },
      {
        id: "nav-settings",
        group: "Navigation",
        label: "Open Settings",
        shortcut: "Ctrl+,",
        keywords: "preferences configuration",
        icon: Settings2,
        onSelect: () => onSelectView("settings"),
      },
      {
        id: "repo-add",
        group: "Repositories",
        label: "Add local repository…",
        keywords: "open folder git",
        icon: Plus,
        onSelect: onAddRepo,
      },
      ...repositories.map((repo) => ({
        id: `repo-${repo.id}`,
        group: "Repositories" as const,
        label: repo.name,
        subtitle: repo.path,
        keywords: `repository ${repo.path}`,
        icon: FolderGit2,
        onSelect: () => onSelectRepo(repo.id),
      })),
      {
        id: "delivery-toggle",
        group: "Delivery",
        label: schedulerPaused ? "Resume scheduler" : "Pause scheduler",
        keywords: "background queue pause resume",
        icon: schedulerPaused ? Play : Pause,
        onSelect: onToggleScheduler,
      },
      {
        id: "delivery-refresh",
        group: "Delivery",
        label: "Refresh repositories and outbox",
        keywords: "reload sync",
        icon: RefreshCw,
        onSelect: onRefreshAll,
      },
      ...(
        [
          { value: "graphite", label: "Theme: Graphite", icon: Moon },
          { value: "oled", label: "Theme: OLED", icon: Moon },
          { value: "light", label: "Theme: Light", icon: Sun },
          { value: "system", label: "Theme: System", icon: Monitor },
        ] as { value: ThemeChoice; label: string; icon: typeof Moon }[]
      ).map((t) => ({
        id: `theme-${t.value}`,
        group: "Appearance" as const,
        label: t.label,
        keywords: `appearance color mode ${t.value}`,
        icon: t.icon,
        onSelect: () => setTheme(t.value),
      })),
      {
        id: "help-onboarding",
        group: "Help",
        label: "Open setup guide",
        keywords: "welcome onboarding git check",
        icon: Sparkles,
        onSelect: onReplayOnboarding,
      },
      ...(onOpenSettingsTab
        ? [
            {
              id: "help-shortcuts",
              group: "Help" as const,
              label: "View keyboard shortcuts",
              keywords: "hotkeys keybindings",
              icon: CheckCircle2,
              onSelect: () => onOpenSettingsTab("shortcuts"),
            },
          ]
        : []),
    ];
    return items;
  }, [
    repositories,
    schedulerPaused,
    onSelectView,
    onSelectRepo,
    onAddRepo,
    onToggleScheduler,
    onRefreshAll,
    onReplayOnboarding,
    onOpenSettingsTab,
    setTheme,
  ]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return commands;
    return commands.filter(
      (item) =>
        item.label.toLowerCase().includes(q) ||
        item.group.toLowerCase().includes(q) ||
        (item.subtitle?.toLowerCase().includes(q) ?? false) ||
        (item.keywords?.toLowerCase().includes(q) ?? false),
    );
  }, [commands, query]);

  const clampedIndex = filtered.length === 0 ? 0 : Math.min(activeIndex, filtered.length - 1);

  const grouped = useMemo(() => {
    const map = new Map<CommandItem["group"], { item: CommandItem; flatIndex: number }[]>();
    filtered.forEach((item, flatIndex) => {
      const list = map.get(item.group) ?? [];
      list.push({ item, flatIndex });
      map.set(item.group, list);
    });
    return [...map.entries()];
  }, [filtered]);

  const execute = (item: CommandItem) => {
    onOpenChange(false);
    item.onSelect();
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.nativeEvent.isComposing || e.keyCode === 229) return;
    if (e.key === "ArrowDown") {
      e.preventDefault();
      if (filtered.length > 0) setActiveIndex((prev) => (prev + 1) % filtered.length);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      if (filtered.length > 0)
        setActiveIndex((prev) => (prev - 1 + filtered.length) % filtered.length);
    } else if (e.key === "Enter") {
      const chosen = filtered[clampedIndex];
      if (chosen) {
        e.preventDefault();
        execute(chosen);
      }
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        showClose={false}
        className="top-[18%] w-[min(560px,92vw)] translate-y-0 gap-0 overflow-hidden p-0"
      >
        <DialogTitle className="sr-only">Command palette</DialogTitle>

        <div className="flex items-center gap-2.5 border-b border-[var(--color-border-subtle)] bg-[var(--color-surface)] px-3.5 py-2.5">
          <Search className="size-4 shrink-0 text-[var(--color-tertiary)]" aria-hidden="true" />
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setActiveIndex(0);
            }}
            onKeyDown={handleKeyDown}
            placeholder="Type a command or search repositories…"
            aria-label="Search commands"
            role="combobox"
            aria-expanded="true"
            aria-controls="command-palette-list"
            className="min-w-0 flex-1 bg-transparent text-[14px] text-[var(--color-text)] placeholder:text-[var(--color-tertiary)] focus:outline-none"
          />
          <KeyboardShortcut keys="Esc" />
        </div>

        <div
          id="command-palette-list"
          ref={listRef}
          role="listbox"
          aria-label="Commands"
          className="max-h-[340px] overflow-y-auto p-1.5"
        >
          {filtered.length === 0 ? (
            <p className="px-3 py-6 text-center text-[13px] text-[var(--color-secondary)]">
              No commands match “{query}”.
            </p>
          ) : (
            grouped.map(([group, entries]) => (
              <div key={group} className="mb-1.5 last:mb-0">
                <div className="px-2.5 py-1 text-[10px] font-medium uppercase tracking-[0.06em] text-[var(--color-tertiary)]">
                  {group}
                </div>
                {entries.map(({ item, flatIndex }) => {
                  const Icon = item.icon;
                  const active = flatIndex === clampedIndex;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      role="option"
                      aria-selected={active}
                      onMouseEnter={() => setActiveIndex(flatIndex)}
                      onClick={() => execute(item)}
                      className={cn(
                        "flex w-full cursor-pointer items-center gap-2.5 rounded-[7px] px-2.5 py-2 text-left text-[13px] transition-colors",
                        active
                          ? "bg-[var(--color-selected)] text-[var(--color-text)]"
                          : "text-[var(--color-secondary)] hover:bg-[var(--color-hover)] hover:text-[var(--color-text)]",
                      )}
                    >
                      <Icon
                        className={cn(
                          "size-4 shrink-0",
                          active ? "text-[var(--color-accent)]" : "text-[var(--color-tertiary)]",
                        )}
                        aria-hidden="true"
                        strokeWidth={1.75}
                      />
                      <div className="min-w-0 flex-1">
                        <div className="truncate font-medium text-[var(--color-text)]">
                          {item.label}
                        </div>
                        {item.subtitle && (
                          <div className="truncate font-[family-name:var(--font-mono)] text-[10px] text-[var(--color-tertiary)]">
                            {item.subtitle}
                          </div>
                        )}
                      </div>
                      {item.shortcut && <KeyboardShortcut keys={item.shortcut} />}
                    </button>
                  );
                })}
              </div>
            ))
          )}
        </div>

        <div className="flex items-center justify-between border-t border-[var(--color-border-subtle)] bg-[var(--color-workspace)] px-3.5 py-2 text-[11px] text-[var(--color-tertiary)]">
          <span>Use ↑↓ to navigate, Enter to run</span>
          <span>Local commands only</span>
        </div>
      </DialogContent>
    </Dialog>
  );
}
