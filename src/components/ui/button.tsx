import { cva, type VariantProps } from "class-variance-authority";
import { Loader2 } from "lucide-react";
import * as React from "react";
import { cn } from "../../lib/utils";

export const buttonVariants = cva(
  "relative inline-flex shrink-0 items-center justify-center gap-1.5 rounded-[var(--radius-control)] font-medium whitespace-nowrap select-none cursor-pointer transition-[background-color,border-color,color,box-shadow,transform] duration-[var(--motion-hover)] ease-[var(--ease-standard)] active:duration-[var(--motion-press)] active:scale-[0.985] focus-visible:outline-2 focus-visible:outline-[var(--color-focus)] focus-visible:outline-offset-2 disabled:pointer-events-none disabled:cursor-not-allowed disabled:bg-[var(--color-elevated)] disabled:text-[var(--color-secondary)] disabled:border-[var(--color-border)] disabled:opacity-75",
  {
    variants: {
      variant: {
        primary:
          "bg-[var(--color-action)] text-[var(--color-on-action)] hover:bg-[var(--color-action-hover)] active:bg-[var(--color-action-pressed)] border border-transparent",
        default:
          "bg-[var(--color-control)] text-[var(--color-text)] border border-[var(--color-border-strong)] shadow-[var(--surface-highlight)] hover:bg-[var(--color-hover)] active:bg-[var(--color-active)]",
        secondary:
          "bg-[var(--color-surface)] text-[var(--color-text)] border border-[var(--color-border)] hover:bg-[var(--color-hover)] active:bg-[var(--color-active)]",
        outline:
          "bg-transparent text-[var(--color-text)] border border-[var(--color-border-strong)] hover:bg-[var(--color-hover)] active:bg-[var(--color-active)]",
        ghost:
          "bg-transparent text-[var(--color-secondary)] border border-transparent hover:bg-[var(--color-hover)] hover:text-[var(--color-text)] active:bg-[var(--color-active)]",
        destructive:
          "bg-[color-mix(in_srgb,var(--color-error)_14%,transparent)] text-[var(--color-error)] border border-[color-mix(in_srgb,var(--color-error)_34%,transparent)] hover:bg-[color-mix(in_srgb,var(--color-error)_22%,transparent)] active:bg-[color-mix(in_srgb,var(--color-error)_28%,transparent)]",
        danger:
          "bg-[color-mix(in_srgb,var(--color-error)_14%,transparent)] text-[var(--color-error)] border border-[color-mix(in_srgb,var(--color-error)_34%,transparent)] hover:bg-[color-mix(in_srgb,var(--color-error)_22%,transparent)] active:bg-[color-mix(in_srgb,var(--color-error)_28%,transparent)]",
        link: "bg-transparent border-transparent text-[var(--color-accent)] hover:underline px-0 h-auto active:scale-100",
        icon: "bg-transparent border border-transparent text-[var(--color-secondary)] hover:bg-[var(--color-hover)] hover:text-[var(--color-text)] active:bg-[var(--color-active)] p-0",
      },
      size: {
        xs: "h-6 px-2 text-[11px] leading-4 [&_svg]:size-3",
        sm: "h-7 px-2.5 text-[12px] leading-4 [&_svg]:size-3.5",
        default:
          "h-[var(--size-button)] px-[var(--pad-control-x)] text-[13px] leading-5 [&_svg]:size-4",
        lg: "h-10 px-[18px] text-[13px] leading-5 [&_svg]:size-[18px]",
        icon: "h-7 w-7 p-0 [&_svg]:size-4",
        "icon-sm": "h-6 w-6 p-0 [&_svg]:size-3.5",
      },
    },
    defaultVariants: {
      variant: "default",
      size: "default",
    },
  },
);

export interface ButtonProps
  extends React.ButtonHTMLAttributes<HTMLButtonElement>,
    VariantProps<typeof buttonVariants> {
  loading?: boolean;
}

export const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(
  (
    { className, variant, size, type = "button", loading = false, disabled, children, ...props },
    ref,
  ) => {
    return (
      <button
        ref={ref}
        type={type}
        disabled={disabled || loading}
        aria-busy={loading || undefined}
        className={cn(buttonVariants({ variant, size }), className)}
        {...props}
      >
        <span className={cn("inline-flex items-center gap-1.5", loading && "invisible")}>
          {children}
        </span>
        {loading && (
          <Loader2
            aria-hidden="true"
            className="absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 animate-spin"
          />
        )}
      </button>
    );
  },
);
Button.displayName = "Button";

export interface IconButtonProps extends Omit<ButtonProps, "children"> {
  label: string;
  children: React.ReactNode;
}

export const IconButton = React.forwardRef<HTMLButtonElement, IconButtonProps>(
  ({ label, size = "icon", variant = "icon", title, ...props }, ref) => {
    return (
      <Button
        ref={ref}
        variant={variant}
        size={size}
        aria-label={label}
        title={title ?? label}
        {...props}
      />
    );
  },
);
IconButton.displayName = "IconButton";
