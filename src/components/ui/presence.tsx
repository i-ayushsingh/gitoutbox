import { useEffect, useRef, useState } from "react";
import { useAppearance } from "../../design-system/themes/themeEngine";

/**
 * Keeps a custom (non-Radix) overlay or side panel mounted briefly while its
 * exit animation plays, returning whether it should render and whether it is
 * currently entering or exiting. Under reduced/off motion it unmounts promptly.
 */
export function usePresence(
  open: boolean,
  exitMs = 130,
): {
  mounted: boolean;
  exiting: boolean;
} {
  const { effectiveReducedMotion } = useAppearance();
  const [mounted, setMounted] = useState(open);
  const [exiting, setExiting] = useState(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    if (timerRef.current) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }

    if (open) {
      setMounted(true);
      setExiting(false);
      return;
    }

    if (!mounted) return;

    if (effectiveReducedMotion || exitMs <= 0) {
      setExiting(false);
      setMounted(false);
      return;
    }

    setExiting(true);
    timerRef.current = setTimeout(() => {
      timerRef.current = null;
      setMounted(false);
      setExiting(false);
    }, exitMs);

    return () => {
      if (timerRef.current) {
        clearTimeout(timerRef.current);
        timerRef.current = null;
      }
    };
  }, [open, exitMs, effectiveReducedMotion, mounted]);

  return { mounted: open || mounted, exiting: !open && exiting };
}
