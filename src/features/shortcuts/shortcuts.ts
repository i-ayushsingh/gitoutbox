export interface ShortcutEntry {
  id: string;
  keys: string;
  label: string;
  group: "Navigation" | "Actions" | "Panels";
}

export const KEYBOARD_SHORTCUTS: ShortcutEntry[] = [
  { id: "command-palette", keys: "Ctrl+K", label: "Open command palette", group: "Actions" },
  { id: "search", keys: "Ctrl+F", label: "Search current view", group: "Actions" },
  { id: "toggle-sidebar", keys: "Ctrl+B", label: "Toggle sidebar", group: "Panels" },
  { id: "escape", keys: "Esc", label: "Close inspector or overlay", group: "Panels" },
  { id: "outbox", keys: "Ctrl+1", label: "Open Outbox", group: "Navigation" },
  { id: "activity", keys: "Ctrl+2", label: "Open Activity", group: "Navigation" },
  { id: "templates", keys: "Ctrl+3", label: "Open Templates", group: "Navigation" },
  { id: "settings", keys: "Ctrl+,", label: "Open Settings", group: "Navigation" },
];
