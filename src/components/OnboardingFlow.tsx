import { open } from "@tauri-apps/plugin-dialog";
import {
  AlertTriangle,
  ArrowRight,
  Check,
  FolderGit2,
  Loader2,
  RefreshCw,
  ShieldCheck,
  X,
} from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { BrandMark } from "../design-system/icons/BrandMark";
import { type ThemeChoice, useAppearance } from "../design-system/themes/themeEngine";
import { api, type GitCheck as GitCheckResult } from "../lib/ipc";
import { cn } from "../lib/utils";
import { Badge, Button, Mono } from "./ui";

interface OnboardingFlowProps {
  onComplete: () => void;
  onRepositoryAdded?: (repoId: number) => void;
}

const THEME_CHOICES: { value: ThemeChoice; label: string; swatch: string }[] = [
  { value: "graphite", label: "Graphite", swatch: "#191A1E" },
  { value: "oled", label: "OLED", swatch: "#000000" },
  { value: "light", label: "Light", swatch: "#F3F4F6" },
  { value: "system", label: "System", swatch: "#2A2D36" },
];

export function OnboardingFlow({ onComplete, onRepositoryAdded }: OnboardingFlowProps) {
  const { theme, setTheme } = useAppearance();
  const [step, setStep] = useState<1 | 2 | 3>(1);
  const [gitCheck, setGitCheck] = useState<GitCheckResult | null>(null);
  const [checkError, setCheckError] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);

  const [addedRepoName, setAddedRepoName] = useState<string | null>(null);
  const [repoNotice, setRepoNotice] = useState<string | null>(null);
  const [repoError, setRepoError] = useState<string | null>(null);
  const [addingRepo, setAddingRepo] = useState(false);

  const runGitCheck = useCallback(() => {
    setChecking(true);
    setCheckError(null);
    api
      .gitCheck()
      .then((res) => {
        setGitCheck(res);
      })
      .catch((err) => {
        setGitCheck(null);
        setCheckError(String(err));
      })
      .finally(() => setChecking(false));
  }, []);

  useEffect(() => {
    if (step === 2 && !gitCheck && !checking && !checkError) {
      runGitCheck();
    }
  }, [step, gitCheck, checking, checkError, runGitCheck]);

  const handlePickRepository = async () => {
    setRepoError(null);
    setRepoNotice(null);
    setAddingRepo(true);
    try {
      const picked = await open({
        directory: true,
        multiple: false,
        title: "Add your first local repository",
      });
      if (typeof picked !== "string") {
        setAddingRepo(false);
        return;
      }
      const result = await api.addRepository(picked);
      setAddedRepoName(result.repository.name);
      if (result.already_exists) {
        setRepoNotice(`"${result.repository.name}" is already tracked in GitOutbox.`);
      } else {
        setRepoNotice(`Added "${result.repository.name}".`);
      }
      onRepositoryAdded?.(result.repository.id);
    } catch (e) {
      setRepoError(String(e));
    } finally {
      setAddingRepo(false);
    }
  };

  const identityReady = Boolean(gitCheck?.user_name && gitCheck?.user_email);

  return (
    <div className="flex min-h-screen w-full flex-col items-center justify-center bg-[var(--color-canvas)] p-6 text-[var(--color-text)]">
      <div className="w-full max-w-[520px] overflow-hidden rounded-[var(--radius-panel)] border border-[var(--color-border)] bg-[var(--color-panel)] shadow-[var(--shadow-inspector)]">
        {/* Top bar with compact 3-step indicator */}
        <div className="flex items-center justify-between border-b border-[var(--color-border-subtle)] bg-[var(--color-surface)] px-6 py-3.5">
          <div className="flex items-center gap-2.5">
            <BrandMark size={20} />
            <span className="text-[12px] text-[var(--color-tertiary)]">Setup guide</span>
          </div>
          <output className="flex items-center gap-1.5" aria-label={`Step ${step} of 3`}>
            {[1, 2, 3].map((s) => (
              <span
                key={s}
                aria-hidden="true"
                className={cn(
                  "h-1.5 rounded-full transition-all",
                  s === step
                    ? "w-6 bg-[var(--color-brand)]"
                    : s < step
                      ? "w-2 bg-[var(--color-accent)]/60"
                      : "w-2 bg-[var(--color-border-strong)]",
                )}
              />
            ))}
          </output>
        </div>

        <div className="p-6">
          {/* Step 1: Welcome + Theme */}
          {step === 1 && (
            <div className="space-y-5">
              <div>
                <h1 className="text-[22px] leading-7 font-semibold tracking-[-0.02em] text-[var(--color-text)]">
                  Welcome to GitOutbox
                </h1>
                <p className="mt-2 text-[13px] leading-relaxed text-[var(--color-secondary)]">
                  Review changes, build commits, and schedule delivery from one local workspace.
                  Everything stays on your machine using your own Git CLI.
                </p>
              </div>

              <div>
                <span className="mb-2 block text-[11px] font-medium uppercase tracking-[0.06em] text-[var(--color-tertiary)]">
                  Choose appearance
                </span>
                <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                  {THEME_CHOICES.map((opt) => {
                    const selected = theme === opt.value;
                    return (
                      <button
                        key={opt.value}
                        type="button"
                        aria-pressed={selected}
                        onClick={() => setTheme(opt.value)}
                        className={cn(
                          "flex cursor-pointer flex-col items-center gap-1.5 rounded-[9px] border px-2 py-2.5 text-[12px] font-medium transition-colors",
                          selected
                            ? "border-[var(--color-brand)] bg-[var(--color-selected)] text-[var(--color-text)]"
                            : "border-[var(--color-border)] bg-[var(--color-workspace)] text-[var(--color-secondary)] hover:bg-[var(--color-hover)]",
                        )}
                      >
                        <span
                          aria-hidden="true"
                          className="size-5 rounded-full border border-[var(--color-border-strong)]"
                          style={{ backgroundColor: opt.swatch }}
                        />
                        {opt.label}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="flex items-center justify-between border-t border-[var(--color-border-subtle)] pt-4">
                <Button variant="ghost" size="sm" onClick={onComplete}>
                  Skip setup
                </Button>
                <Button variant="primary" onClick={() => setStep(2)}>
                  Continue
                  <ArrowRight className="size-3.5" aria-hidden="true" />
                </Button>
              </div>
            </div>
          )}

          {/* Step 2: Environment check */}
          {step === 2 && (
            <div className="space-y-5">
              <div className="flex items-start justify-between gap-3">
                <div>
                  <h1 className="text-[20px] leading-7 font-semibold tracking-[-0.02em] text-[var(--color-text)]">
                    Environment check
                  </h1>
                  <p className="mt-1 text-[13px] text-[var(--color-secondary)]">
                    Verifying local Git availability and global author configuration.
                  </p>
                </div>
                <Button variant="outline" size="sm" onClick={runGitCheck} disabled={checking}>
                  <RefreshCw
                    className={cn("size-3.5", checking && "animate-spin")}
                    aria-hidden="true"
                  />
                  Retry
                </Button>
              </div>

              <div className="divide-y divide-[var(--color-border-subtle)] rounded-[9px] border border-[var(--color-border)] bg-[var(--color-workspace)]">
                {checkError ? (
                  <div className="flex items-start gap-2 p-3.5 text-[12px] text-[var(--color-error)]">
                    <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
                    <span>{checkError}</span>
                  </div>
                ) : checking && !gitCheck ? (
                  <div className="flex items-center gap-2.5 p-4 text-[13px] text-[var(--color-secondary)]">
                    <Loader2 className="size-4 animate-spin text-[var(--color-accent)]" />
                    Checking local Git CLI…
                  </div>
                ) : (
                  <>
                    <CheckRow
                      ok={Boolean(gitCheck?.installed)}
                      label="Git CLI"
                      value={gitCheck?.installed ? (gitCheck.version ?? "Installed") : "Not found"}
                    />
                    <CheckRow
                      ok={identityReady}
                      optional
                      label="Global Git identity"
                      value={
                        identityReady
                          ? `${gitCheck?.user_name} <${gitCheck?.user_email}>`
                          : "Not set globally"
                      }
                    />
                  </>
                )}
              </div>

              {gitCheck && !gitCheck.installed && (
                <div className="flex items-start gap-2 rounded-[8px] border border-[color-mix(in_srgb,var(--color-warning)_32%,transparent)] bg-[color-mix(in_srgb,var(--color-warning)_10%,var(--color-surface))] px-3 py-2 text-[12px] text-[var(--color-warning)]">
                  <AlertTriangle className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
                  <span>
                    Git CLI was not detected on PATH. You can still enter the workspace, then
                    install Git and recheck in Settings &rarr; Git.
                  </span>
                </div>
              )}

              {gitCheck?.installed && !identityReady && (
                <div className="flex items-start gap-2 rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface)] px-3 py-2 text-[12px] text-[var(--color-secondary)]">
                  <ShieldCheck
                    className="mt-0.5 size-3.5 shrink-0 text-[var(--color-accent)]"
                    aria-hidden="true"
                  />
                  <span>
                    Global <Mono>user.name</Mono> or <Mono>user.email</Mono> is not set. That is
                    okay if you configure identity per repository.
                  </span>
                </div>
              )}

              <div className="flex items-center justify-between border-t border-[var(--color-border-subtle)] pt-4">
                <Button variant="ghost" size="sm" onClick={() => setStep(1)}>
                  Back
                </Button>
                <div className="flex items-center gap-2">
                  <Button variant="ghost" size="sm" onClick={onComplete}>
                    Skip setup
                  </Button>
                  <Button variant="primary" onClick={() => setStep(3)}>
                    Continue
                    <ArrowRight className="size-3.5" aria-hidden="true" />
                  </Button>
                </div>
              </div>
            </div>
          )}

          {/* Step 3: First repository (optional) */}
          {step === 3 && (
            <div className="space-y-5">
              <div>
                <h1 className="text-[20px] leading-7 font-semibold tracking-[-0.02em] text-[var(--color-text)]">
                  Add your first repository
                </h1>
                <p className="mt-1 text-[13px] leading-relaxed text-[var(--color-secondary)]">
                  Optional. Point GitOutbox at a local Git repository folder, or skip and add one
                  anytime from the sidebar.
                </p>
              </div>

              <div className="rounded-[10px] border border-[var(--color-border)] bg-[var(--color-workspace)] p-4">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex items-center gap-2.5">
                    <FolderGit2 className="size-5 text-[var(--color-accent)]" aria-hidden="true" />
                    <div>
                      <div className="text-[13px] font-medium text-[var(--color-text)]">
                        {addedRepoName ?? "Local Git repository"}
                      </div>
                      <div className="text-[11px] text-[var(--color-tertiary)]">
                        No files are uploaded or modified when adding a repository.
                      </div>
                    </div>
                  </div>
                  <Button
                    variant={addedRepoName ? "outline" : "primary"}
                    size="sm"
                    onClick={handlePickRepository}
                    disabled={addingRepo}
                  >
                    {addingRepo ? "Opening…" : addedRepoName ? "Add another" : "Choose folder…"}
                  </Button>
                </div>

                {repoNotice && (
                  <p className="mt-3 flex items-center gap-1.5 text-[12px] text-[var(--color-success)]">
                    <Check className="size-3.5 shrink-0" aria-hidden="true" />
                    {repoNotice}
                  </p>
                )}
                {repoError && (
                  <p
                    role="alert"
                    className="mt-3 flex items-start gap-1.5 text-[12px] text-[var(--color-error)]"
                  >
                    <X className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
                    <span>{repoError}</span>
                  </p>
                )}
              </div>

              <div className="flex items-center justify-between border-t border-[var(--color-border-subtle)] pt-4">
                <Button variant="ghost" size="sm" onClick={() => setStep(2)}>
                  Back
                </Button>
                <div className="flex items-center gap-2">
                  {!addedRepoName && (
                    <Button variant="ghost" size="sm" onClick={onComplete}>
                      Skip for now
                    </Button>
                  )}
                  <Button variant="primary" onClick={onComplete}>
                    Enter workspace
                    <ArrowRight className="size-3.5" aria-hidden="true" />
                  </Button>
                </div>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

function CheckRow({
  ok,
  optional = false,
  label,
  value,
}: {
  ok: boolean;
  optional?: boolean;
  label: string;
  value: string;
}) {
  return (
    <div className="flex items-center justify-between gap-3 px-3.5 py-2.5 text-[12px]">
      <div className="flex items-center gap-2">
        <span className="font-medium text-[var(--color-text)]">{label}</span>
        {optional && !ok && <Badge variant="warning">Optional</Badge>}
      </div>
      <div className="flex min-w-0 items-center gap-2">
        <Mono className="max-w-[230px] truncate text-[11px] text-[var(--color-secondary)]">
          {value}
        </Mono>
        {ok ? (
          <Check className="size-3.5 shrink-0 text-[var(--color-success)]" aria-hidden="true" />
        ) : optional ? (
          <AlertTriangle
            className="size-3.5 shrink-0 text-[var(--color-warning)]"
            aria-hidden="true"
          />
        ) : (
          <X className="size-3.5 shrink-0 text-[var(--color-error)]" aria-hidden="true" />
        )}
      </div>
    </div>
  );
}
