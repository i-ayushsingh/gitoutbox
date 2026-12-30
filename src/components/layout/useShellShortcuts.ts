import { useEffect } from "react";

interface ShortcutHandlers {
  onToggleSidebar: () => void;
  onOpenSettings: () => void;
  onSelectOutbox: () => void;
  onSelectActivity: () => void;
  onSelectTemplates: () => void;
  onFocusSearch: () => void;
  onToggleCommandPalette?: () => void;
}

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName.toLowerCase();
  if (tag === "input" || tag === "textarea" || tag === "select") return true;
  if (target.isContentEditable) return true;
  return false;
}

function hasOpenModal(): boolean {
  return Boolean(document.querySelector('[role="dialog"], [role="alertdialog"]'));
}

export function useShellShortcuts({
  onToggleSidebar,
  onOpenSettings,
  onSelectOutbox,
  onSelectActivity,
  onSelectTemplates,
  onFocusSearch,
  onToggleCommandPalette,
}: ShortcutHandlers) {
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.isComposing || e.keyCode === 229) return;
      if (e.altKey || e.shiftKey) return;
      const ctrl = e.ctrlKey || e.metaKey;
      if (!ctrl) return;

      const key = e.key.toLowerCase();

      // Ctrl+K toggles Command Palette (unless a non-palette modal is blocking).
      if (key === "k" && onToggleCommandPalette) {
        if (hasOpenModal()) return;
        e.preventDefault();
        onToggleCommandPalette();
        return;
      }

      if (hasOpenModal()) return;

      if (key === "f") {
        e.preventDefault();
        onFocusSearch();
        return;
      }

      if (isEditableTarget(e.target)) return;

      switch (key) {
        case "b":
          e.preventDefault();
          onToggleSidebar();
          break;
        case ",":
          e.preventDefault();
          onOpenSettings();
          break;
        case "1":
          e.preventDefault();
          onSelectOutbox();
          break;
        case "2":
          e.preventDefault();
          onSelectActivity();
          break;
        case "3":
          e.preventDefault();
          onSelectTemplates();
          break;
      }
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    onToggleSidebar,
    onOpenSettings,
    onSelectOutbox,
    onSelectActivity,
    onSelectTemplates,
    onFocusSearch,
    onToggleCommandPalette,
  ]);
}
