import { AlertTriangle, Check, Copy, RotateCcw } from "lucide-react";
import { Component, type ReactNode } from "react";
import { cn } from "../lib/utils";
import { Button } from "./ui";

interface Props {
  children: ReactNode;
  scope?: string;
  variant?: "fullscreen" | "workspace";
  onReset?: () => void;
  resetLabel?: string;
}

interface State {
  hasError: boolean;
  error: Error | null;
  copied: boolean;
}

function sanitizeErrorMessage(msg: string): string {
  return msg
    .replace(/(https?:\/\/)[^@\s/]+@/gi, "$1[REDACTED]@")
    .replace(/(authorization:\s*(?:bearer|basic)\s+)\S+/gi, "$1[REDACTED]")
    .replace(/([?&](?:token|access_token|key|password|secret)=)[^&\s]+/gi, "$1[REDACTED]");
}

export class ErrorBoundary extends Component<Props, State> {
  state: State = { hasError: false, error: null, copied: false };

  static getDerivedStateFromError(error: Error): Partial<State> {
    return { hasError: true, error };
  }

  componentDidCatch(error: Error, info: React.ErrorInfo) {
    console.error(`[ErrorBoundary:${this.props.scope ?? "app"}]`, error, info.componentStack);
  }

  private handleCopy = () => {
    const scope = this.props.scope ?? "application";
    const message = sanitizeErrorMessage(this.state.error?.message ?? "Unknown error");
    const stack = sanitizeErrorMessage(this.state.error?.stack ?? "");
    const payload = `GitOutbox error report (${scope})\n${message}${stack ? `\n\n${stack}` : ""}`;
    navigator.clipboard?.writeText(payload).catch(() => {});
    this.setState({ copied: true });
    setTimeout(() => this.setState({ copied: false }), 1500);
  };

  render() {
    if (this.state.hasError) {
      const isWorkspace = this.props.variant === "workspace";
      const safeMessage = sanitizeErrorMessage(
        this.state.error?.message ?? "An unexpected error occurred.",
      );
      const safeStack = this.state.error?.stack ? sanitizeErrorMessage(this.state.error.stack) : "";

      return (
        <div
          role="alert"
          className={cn(
            "flex flex-col items-center justify-center gap-4 bg-[var(--color-workspace)] p-8 text-center text-[var(--color-text)]",
            isWorkspace ? "h-full min-h-[280px] w-full" : "h-screen w-screen",
          )}
        >
          <AlertTriangle className="size-8 text-[var(--color-error)]" strokeWidth={1.5} />
          <div>
            <h2 className="text-[16px] font-semibold">
              {this.props.scope
                ? `${this.props.scope} encountered an error`
                : "Something went wrong"}
            </h2>
            <p className="mt-1 max-w-md text-[13px] text-[var(--color-secondary)]">{safeMessage}</p>
          </div>

          <div className="flex flex-wrap items-center justify-center gap-2">
            <Button
              variant="primary"
              size="sm"
              onClick={() => {
                this.setState({ hasError: false, error: null, copied: false });
              }}
            >
              <RotateCcw className="size-3.5" aria-hidden="true" />
              Try again
            </Button>
            {this.props.onReset && (
              <Button
                variant="outline"
                size="sm"
                onClick={() => {
                  this.setState({ hasError: false, error: null, copied: false });
                  this.props.onReset?.();
                }}
              >
                {this.props.resetLabel ?? "Return to Outbox"}
              </Button>
            )}
            <Button variant="ghost" size="sm" onClick={this.handleCopy}>
              {this.state.copied ? (
                <>
                  <Check className="size-3.5 text-[var(--color-success)]" aria-hidden="true" />
                  Copied
                </>
              ) : (
                <>
                  <Copy className="size-3.5" aria-hidden="true" />
                  Copy details
                </>
              )}
            </Button>
          </div>

          {safeStack && (
            <details className="w-full max-w-xl rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface)] p-3 text-left text-[11px]">
              <summary className="cursor-pointer select-none font-medium text-[var(--color-secondary)]">
                Technical details (sanitized)
              </summary>
              <pre className="mt-2 max-h-48 overflow-auto whitespace-pre-wrap break-words font-[family-name:var(--font-mono)] text-[11px] text-[var(--color-tertiary)]">
                {safeStack}
              </pre>
            </details>
          )}
        </div>
      );
    }
    return this.props.children;
  }
}
