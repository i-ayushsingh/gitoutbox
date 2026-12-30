/**
 * Original minimal geometric SVG illustrating GitOutbox's core workflow:
 * Changes → Drafts → Scheduled delivery.
 * Pure local inline SVG, zero external assets, respects active theme tokens.
 */
export function WorkflowIllustration({ className }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 220 64"
      width="220"
      height="64"
      fill="none"
      aria-hidden="true"
      className={className}
    >
      {/* Connector lines */}
      <path
        d="M52 32H84M136 32H168"
        stroke="var(--color-border-strong)"
        strokeWidth="1.5"
        strokeDasharray="3 3"
        strokeLinecap="round"
      />
      <path
        d="M78 27L84 32L78 37"
        stroke="var(--color-tertiary)"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M162 27L168 32L162 37"
        stroke="var(--color-brand)"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />

      {/* Node 1: Changes */}
      <rect
        x="8"
        y="12"
        width="44"
        height="40"
        rx="8"
        fill="var(--color-elevated)"
        stroke="var(--color-border-strong)"
        strokeWidth="1"
      />
      <path
        d="M19 25H34M19 32H41M19 39H29"
        stroke="var(--color-secondary)"
        strokeWidth="2"
        strokeLinecap="round"
      />

      {/* Node 2: Drafts */}
      <rect
        x="88"
        y="12"
        width="44"
        height="40"
        rx="8"
        fill="var(--color-elevated)"
        stroke="var(--color-border-strong)"
        strokeWidth="1"
      />
      <rect
        x="99"
        y="22"
        width="22"
        height="20"
        rx="3"
        stroke="var(--color-text)"
        strokeWidth="1.5"
      />
      <rect
        x="105"
        y="28"
        width="10"
        height="8"
        rx="1.5"
        fill="var(--color-brand)"
        opacity="0.85"
      />

      {/* Node 3: Scheduled Delivery */}
      <rect
        x="168"
        y="12"
        width="44"
        height="40"
        rx="8"
        fill="color-mix(in srgb, var(--color-brand) 14%, var(--color-elevated))"
        stroke="color-mix(in srgb, var(--color-brand) 48%, var(--color-border))"
        strokeWidth="1"
      />
      <circle cx="190" cy="32" r="10" stroke="var(--color-accent)" strokeWidth="1.5" />
      <path
        d="M190 27V32L194 34.5"
        stroke="var(--color-text)"
        strokeWidth="1.75"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}
