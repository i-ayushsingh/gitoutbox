import darkMark from "../../../assets/brand/v2/dark.svg";
import lightMark from "../../../assets/brand/v2/light.svg";
import { useAppearance } from "../themes/themeEngine";
import { cn } from "../../lib/utils";

/**
 * Approved Phase 3J GitOutbox brand lockup.
 * Uses dark.svg on dark themes (Graphite / OLED) and light.svg on Light.
 * Preserves aspect ratio and clear space; live Geist Sans 600 wordmark.
 */
export function BrandMark({
  collapsed = false,
  size = 20,
  className,
}: {
  collapsed?: boolean;
  size?: number;
  className?: string;
}) {
  const { resolvedTheme } = useAppearance();
  const src = resolvedTheme === "light" ? lightMark : darkMark;

  return (
    <span className={cn("inline-flex shrink-0 items-center gap-2.5 select-none", className)}>
      <img
        src={src}
        alt="GitOutbox"
        width={size}
        height={size}
        className="shrink-0 object-contain"
        style={{ width: size, height: size }}
        draggable={false}
      />
      {!collapsed && (
        <span className="truncate font-[family-name:var(--font-sans)] text-[17px] leading-6 font-semibold tracking-[-0.025em] text-[var(--color-text)]">
          GitOutbox
        </span>
      )}
    </span>
  );
}
