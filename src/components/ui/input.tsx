import { Search, X } from "lucide-react";
import * as React from "react";
import { cn } from "../../lib/utils";

export const Input = React.forwardRef<
  HTMLInputElement,
  React.InputHTMLAttributes<HTMLInputElement>
>(({ className, type = "text", ...props }, ref) => (
  <input
    ref={ref}
    type={type}
    className={cn(
      "h-[var(--size-input)] w-full rounded-[var(--radius-control)] border border-[var(--color-border)] bg-[var(--color-canvas)] px-2.5 text-[13px] text-[var(--color-text)] select-text placeholder:text-[var(--color-tertiary)] transition-[border-color,background-color] duration-[var(--duration-100)] hover:border-[var(--color-border-strong)] focus-visible:border-[var(--color-focus)] focus-visible:outline-2 focus-visible:outline-[var(--color-focus)] focus-visible:outline-offset-1 disabled:cursor-not-allowed disabled:opacity-50",
      className,
    )}
    {...props}
  />
));
Input.displayName = "Input";

export interface SearchInputProps
  extends Omit<React.InputHTMLAttributes<HTMLInputElement>, "type"> {
  onClear?: () => void;
  wrapperClassName?: string;
}

export const SearchInput = React.forwardRef<HTMLInputElement, SearchInputProps>(
  ({ className, wrapperClassName, value, onClear, placeholder = "Search…", ...props }, ref) => {
    const hasValue = typeof value === "string" && value.length > 0;
    return (
      <div className={cn("relative flex items-center", wrapperClassName)}>
        <Search
          aria-hidden="true"
          className="pointer-events-none absolute left-2.5 size-3.5 text-[var(--color-tertiary)]"
          strokeWidth={1.75}
        />
        <Input
          ref={ref}
          type="search"
          value={value}
          placeholder={placeholder}
          className={cn("h-8 pl-8 text-[12px]", hasValue && onClear && "pr-7", className)}
          {...props}
        />
        {hasValue && onClear && (
          <button
            type="button"
            onClick={onClear}
            aria-label="Clear search"
            className="absolute right-1.5 inline-flex size-5 items-center justify-center rounded-[var(--radius-indicator)] text-[var(--color-tertiary)] hover:bg-[var(--color-hover)] hover:text-[var(--color-text)] cursor-pointer"
          >
            <X className="size-3" aria-hidden="true" />
          </button>
        )}
      </div>
    );
  },
);
SearchInput.displayName = "SearchInput";

export interface TextareaProps extends React.TextareaHTMLAttributes<HTMLTextAreaElement> {
  autoGrow?: boolean;
}

export const Textarea = React.forwardRef<HTMLTextAreaElement, TextareaProps>(
  ({ className, autoGrow = false, onInput, ...props }, ref) => {
    const innerRef = React.useRef<HTMLTextAreaElement | null>(null);
    const setRefs = React.useCallback(
      (node: HTMLTextAreaElement | null) => {
        innerRef.current = node;
        if (typeof ref === "function") ref(node);
        else if (ref) ref.current = node;
      },
      [ref],
    );

    const handleInput = (e: React.InputEvent<HTMLTextAreaElement>) => {
      if (autoGrow && innerRef.current) {
        innerRef.current.style.height = "auto";
        innerRef.current.style.height = `${innerRef.current.scrollHeight}px`;
      }
      onInput?.(e);
    };

    return (
      <textarea
        ref={setRefs}
        onInput={handleInput}
        className={cn(
          "w-full rounded-[var(--radius-control)] border border-[var(--color-border)] bg-[var(--color-canvas)] px-2.5 py-2 text-[13px] leading-[1.45] text-[var(--color-text)] select-text placeholder:text-[var(--color-tertiary)] transition-[border-color,background-color] duration-[var(--duration-100)] hover:border-[var(--color-border-strong)] focus-visible:border-[var(--color-focus)] focus-visible:outline-2 focus-visible:outline-[var(--color-focus)] focus-visible:outline-offset-1 disabled:cursor-not-allowed disabled:opacity-50",
          autoGrow && "resize-none overflow-hidden",
          className,
        )}
        {...props}
      />
    );
  },
);
Textarea.displayName = "Textarea";
