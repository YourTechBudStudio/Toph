import { RefreshCcw } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';

import {
  SYSTEM_DEFAULT_AUDIO_DEVICE_ID,
  type ActiveInputDeviceFallback,
  type DesktopApi,
  type DictationPhase,
  type OverlaySize,
} from '@toph/desktop-contracts';

import { useDesktopState } from '../hooks/use-desktop-state';
import { useElementSize } from '../hooks/use-element-size';
import { useLingeringValue } from '../hooks/use-lingering-value';
import { useOverlaySounds } from '../hooks/use-overlay-sounds';
import { pillTransitionMs, useOverlayPillSize } from './use-overlay-pill-size';

// The pill is always given an exact size, because CSS cannot animate to or from a content-based one.
const pillBorder = 2;
const idlePillSize: OverlaySize = { width: 72, height: 8 };

type RuleSwitcherVisibleMode = 'selecting' | 'selected' | 'disabled';
type PendingRuleSelection = {
  rulePresetId: string;
  previousActiveRulePresetId: string | null;
};
type OverlayStatusKind = 'failed' | 'copied' | 'inputFallback' | 'audioNotice' | 'plain';
type OverlayStatus = {
  kind: OverlayStatusKind;
  phase: DictationPhase;
  text: string;
  /** Second line, shown only for `inputFallback`. */
  inputLabel: string | null;
  retryableSessionId: string | null;
};

const statusTextByPhase: Record<DictationPhase, string> = {
  idle: 'Working...',
  listening: 'Listening...',
  transcribing: 'Transcribing...',
  polishing: 'Polishing...',
  copied: 'Transcription copied',
  no_speech: 'No speech detected',
  cancelled: 'Cancelled',
  failed: 'Failed',
};

// Radii are finite because `rounded-full` is infinite, which cannot ease into the rule switcher's.
const statusPillByKind: Record<
  OverlayStatusKind,
  { minWidth: number; height: number; className: string }
> = {
  failed: {
    minWidth: 164,
    height: 44,
    className: 'rounded-[22px] border-accent-red/36 bg-[rgba(63,32,45,0.96)]',
  },
  copied: {
    minWidth: 164,
    height: 44,
    className: 'rounded-[22px] border-accent-green/28 bg-canvas/95',
  },
  inputFallback: {
    minWidth: 164,
    height: 64,
    className: 'rounded-[28px] border-accent-amber/28 bg-canvas/95',
  },
  audioNotice: {
    minWidth: 320,
    height: 44,
    className: 'rounded-[22px] border-accent-amber/28 bg-canvas/95',
  },
  plain: {
    minWidth: 164,
    height: 44,
    className: 'rounded-[22px] border-white/8 bg-canvas/95',
  },
};
const maxStatusPillWidth = 512;

/**
 * The one place that decides which status the pill shows. A dictation's result outranks a device
 * notice; everything visual follows from the returned `kind`.
 */
function resolveOverlayStatus({
  phase,
  inputFallback,
  audioFallbackNotice,
  retryableSessionId,
}: {
  phase: DictationPhase;
  inputFallback: ActiveInputDeviceFallback | null;
  audioFallbackNotice: string | null;
  retryableSessionId: string | null;
}): OverlayStatus | null {
  const base = { phase, text: statusTextByPhase[phase], inputLabel: null, retryableSessionId };
  if (phase === 'failed' || phase === 'copied') {
    return { ...base, kind: phase };
  }

  if (phase === 'listening' && inputFallback) {
    return {
      ...base,
      kind: 'inputFallback',
      inputLabel: inputFallback.defaultLabel ?? 'System Default Microphone',
    };
  }

  if (audioFallbackNotice) {
    return { ...base, kind: 'audioNotice', text: audioFallbackNotice };
  }

  return phase === 'idle' ? null : { ...base, kind: 'plain' };
}

function resolveRuleSwitcherWidth(ruleCount: number, mode: RuleSwitcherVisibleMode) {
  // Do not use viewport units here: the viewport is the current Electron overlay
  // window, so vw-based sizing can trap the selector at the old pill width.
  if (mode === 'selected') {
    return 420;
  }

  if (mode === 'disabled') {
    return 440;
  }

  return ruleCount <= 1 ? 300 : ruleCount <= 2 ? 500 : ruleCount <= 4 ? 720 : 840;
}

function resolveStatusPillSize(kind: OverlayStatusKind, contentWidth: number): OverlaySize {
  const { minWidth, height } = statusPillByKind[kind];
  return {
    width: Math.min(maxStatusPillWidth, Math.max(minWidth, contentWidth + pillBorder)),
    height,
  };
}

function resolvePillClass(status: OverlayStatus | null, ruleSwitcherOpen: boolean) {
  if (ruleSwitcherOpen) {
    return 'rounded-[28px] border-white/8 bg-canvas/98 shadow-[inset_0_1px_0_rgba(255,255,255,0.04)]';
  }

  if (!status) {
    return 'rounded-[22px] border-white/8 bg-canvas shadow-[0_4px_12px_rgba(0,0,0,0.2)]';
  }

  return `shadow-[0_8px_24px_rgba(0,0,0,0.3)] ${statusPillByKind[status.kind].className}`;
}

export function OverlayApp({
  client,
  soundsEnabled = true,
}: {
  client: DesktopApi;
  soundsEnabled?: boolean;
}) {
  const [pendingRuleSelection, setPendingRuleSelection] = useState<PendingRuleSelection | null>(
    null,
  );
  const [audioFallbackNotice, setAudioFallbackNotice] = useState<string | null>(null);
  const [retryingFailureSessionId, setRetryingFailureSessionId] = useState<string | null>(null);
  const [statusRef, statusContentSize] = useElementSize();
  const [ruleSwitcherRef, ruleSwitcherContentSize] = useElementSize();
  const state = useDesktopState(client);
  const showAudioFallback = useCallback((device: { label: string | null }) => {
    setAudioFallbackNotice(
      `${device.label ?? 'Selected output'} is unavailable. Using System Default.`,
    );
  }, []);
  useOverlaySounds(
    client,
    soundsEnabled,
    state?.settings.audio.outputDevice ?? {
      id: SYSTEM_DEFAULT_AUDIO_DEVICE_ID,
      label: null,
    },
    showAudioFallback,
  );

  const phase = state?.phase ?? 'idle';
  const activeDictationVisible = phase !== 'idle';
  const retryableFailureSessionId =
    phase === 'failed' && state?.activeFailure?.canRetry ? state.activeFailure.sessionId : null;
  const status = resolveOverlayStatus({
    phase,
    inputFallback: state?.activeInputDeviceFallback ?? null,
    audioFallbackNotice,
    retryableSessionId: retryableFailureSessionId,
  });
  const renderedStatus = useLingeringValue(status, pillTransitionMs);

  const ruleSwitcherMode = state?.ruleSwitcher.mode ?? 'idle';
  const ruleSwitcherOpen = ruleSwitcherMode !== 'idle';
  const ruleSwitcherSelecting = ruleSwitcherMode === 'selecting';
  const rulePresets = state?.polish.rulePresets ?? [];
  const activeRulePresetId = state?.settings.polish.rulePresetId ?? null;
  const renderedRuleSwitcher = useLingeringValue(
    ruleSwitcherMode === 'idle'
      ? null
      : {
          mode: ruleSwitcherMode,
          width: resolveRuleSwitcherWidth(rulePresets.length, ruleSwitcherMode),
          selectedRulePresetId: state?.ruleSwitcher.selectedRulePresetId ?? null,
          message: state?.ruleSwitcher.message ?? null,
        },
    pillTransitionMs,
  );

  let targetPillSize: OverlaySize | null = idlePillSize;
  if (ruleSwitcherOpen && renderedRuleSwitcher) {
    targetPillSize = ruleSwitcherContentSize && {
      width: renderedRuleSwitcher.width,
      height: ruleSwitcherContentSize.height + pillBorder,
    };
  } else if (status) {
    targetPillSize =
      statusContentSize && resolveStatusPillSize(status.kind, statusContentSize.width);
  }
  const pillSize = useOverlayPillSize(client, idlePillSize, targetPillSize);

  useEffect(() => {
    if (!audioFallbackNotice) {
      return;
    }

    const timer = setTimeout(() => {
      setAudioFallbackNotice(null);
    }, 4_000);
    return () => {
      clearTimeout(timer);
    };
  }, [audioFallbackNotice]);

  useEffect(() => {
    if (ruleSwitcherMode !== 'idle') {
      return;
    }

    setPendingRuleSelection(null);
  }, [ruleSwitcherMode]);

  const cancelCapture = () => {
    void client.cancelCapture().catch((error: unknown) => {
      console.error('Toph could not cancel dictation.', error);
    });
  };

  const retryFailedSession = () => {
    if (!retryableFailureSessionId) {
      return;
    }

    setRetryingFailureSessionId(retryableFailureSessionId);
    void client
      .rerunSession(retryableFailureSessionId)
      .catch((error: unknown) => {
        console.error('Toph could not retry the failed dictation.', error);
      })
      .finally(() => {
        setRetryingFailureSessionId(null);
      });
  };

  const closeRuleSwitcher = () => {
    void client.closeRuleSwitcher().catch((error: unknown) => {
      console.error('Toph could not close the rule switcher.', error);
    });
  };

  const selectRulePreset = (rulePresetId: string) => {
    setPendingRuleSelection((current) => ({
      rulePresetId,
      previousActiveRulePresetId: current?.previousActiveRulePresetId ?? activeRulePresetId,
    }));
    void client.selectRuleSwitcherPreset(rulePresetId).catch((error: unknown) => {
      setPendingRuleSelection(null);
      console.error('Toph could not switch writing rules.', error);
    });
  };

  useEffect(() => {
    if (ruleSwitcherMode === 'idle' && !activeDictationVisible) {
      return;
    }

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        if (ruleSwitcherMode !== 'idle') {
          closeRuleSwitcher();
          return;
        }

        cancelCapture();
        return;
      }

      if (!ruleSwitcherSelecting || !/^[1-9]$/.test(event.key)) {
        return;
      }

      const rulePreset = rulePresets[Number(event.key) - 1];
      if (!rulePreset) {
        return;
      }

      event.preventDefault();
      selectRulePreset(rulePreset.id);
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [
    activeDictationVisible,
    cancelCapture,
    closeRuleSwitcher,
    rulePresets,
    ruleSwitcherMode,
    ruleSwitcherSelecting,
    selectRulePreset,
  ]);

  const collapsed = !status && !ruleSwitcherOpen;

  return (
    <main
      className="flex h-screen w-screen flex-col items-center justify-end pb-2"
      aria-label={collapsed ? 'Toph ready' : 'Toph active'}
    >
      {/* The Electron overlay window sits flush to the screen bottom; keep the
      visible pill bottom-anchored so active growth expands upward. */}
      <section
        className={`grid shrink-0 place-content-center place-items-center overflow-hidden border transition-[width,height,border-radius,border-color,background-color,box-shadow] ease-[cubic-bezier(0.16,1,0.3,1)] ${resolvePillClass(status, ruleSwitcherOpen)}`}
        style={{ ...pillSize, transitionDuration: `${pillTransitionMs}ms` }}
        aria-hidden={collapsed}
      >
        {renderedStatus ? (
          <div
            ref={statusRef}
            inert={!status || ruleSwitcherOpen}
            className={`col-start-1 row-start-1 w-max max-w-127.5 transition-[opacity,visibility] duration-200 ease-out starting:opacity-0 ${status && !ruleSwitcherOpen ? 'visible opacity-100 delay-150' : 'invisible opacity-0 delay-0'}`}
          >
            <OverlayStatusContent
              status={renderedStatus}
              retrying={
                renderedStatus.retryableSessionId !== null &&
                retryingFailureSessionId === renderedStatus.retryableSessionId
              }
              onRetry={retryFailedSession}
              onDismiss={cancelCapture}
            />
          </div>
        ) : null}
        {renderedRuleSwitcher ? (
          <div
            ref={ruleSwitcherRef}
            key={renderedRuleSwitcher.mode}
            inert={!ruleSwitcherOpen}
            style={{ width: renderedRuleSwitcher.width }}
            className={`col-start-1 row-start-1 transition-[opacity,translate,scale] duration-150 ease-out starting:opacity-0 ${ruleSwitcherOpen ? 'opacity-100 translate-y-0 scale-100' : 'opacity-0 translate-y-1 scale-[0.985]'}`}
          >
            {/* A separate element, because an entrance animation overrides the fade-out above. */}
            <div
              className={
                renderedRuleSwitcher.mode === 'selecting'
                  ? 'animate-rule-switcher-content-enter [animation-delay:120ms]'
                  : undefined
              }
            >
              <RuleSwitcherContent
                mode={renderedRuleSwitcher.mode}
                rulePresets={rulePresets}
                activeRulePresetId={
                  pendingRuleSelection
                    ? pendingRuleSelection.previousActiveRulePresetId
                    : activeRulePresetId
                }
                pendingRulePresetId={pendingRuleSelection?.rulePresetId ?? null}
                selectedRulePresetId={renderedRuleSwitcher.selectedRulePresetId}
                message={renderedRuleSwitcher.message}
                onSelect={selectRulePreset}
                onClose={closeRuleSwitcher}
              />
            </div>
          </div>
        ) : null}
      </section>
    </main>
  );
}

function OverlayStatusContent({
  status,
  retrying,
  onRetry,
  onDismiss,
}: {
  status: OverlayStatus;
  retrying: boolean;
  onRetry: () => void;
  onDismiss: () => void;
}) {
  const { kind, phase, text, inputLabel, retryableSessionId } = status;
  const twoLine = kind === 'inputFallback';

  return (
    <div className={`flex items-center gap-3 ${twoLine ? 'pr-4.5 pl-5.5' : 'px-4'}`}>
      <div className={`flex size-5 shrink-0 items-center justify-center ${twoLine ? 'mr-1' : ''}`}>
        <OverlayStatusIndicator status={status} />
      </div>

      {twoLine ? (
        <div className="min-w-0 flex-1 text-left">
          <h2 className="m-0 text-xs font-medium tracking-tight whitespace-nowrap text-text-secondary">
            {text}
          </h2>
          <p className="m-0 mt-0.5 flex min-w-0 items-center gap-2 text-sm leading-tight tracking-tight whitespace-nowrap">
            <span className="size-1.5 shrink-0 rounded-full bg-accent-amber shadow-[0_0_0_4px_rgba(245,169,127,0.12)]" />
            <span className="shrink-0 font-semibold text-accent-amber">Using default input</span>
            <span className="truncate font-medium text-text-secondary">{inputLabel}</span>
          </p>
        </div>
      ) : (
        <h2 className="m-0 min-w-0 truncate text-left text-[0.92rem] font-medium tracking-tight text-text-primary">
          {text}
        </h2>
      )}

      {phase !== 'idle' ? (
        <>
          {retryableSessionId ? (
            <OverlayRetryButton
              aria-label="Retry this session"
              onClick={onRetry}
              retrying={retrying}
              className="size-6"
            />
          ) : null}
          <OverlayCloseButton
            aria-label={
              phase === 'listening' || phase === 'transcribing' || phase === 'polishing'
                ? 'Cancel dictation'
                : 'Dismiss status'
            }
            onClick={onDismiss}
            className="size-6 text-[1.05rem]"
          />
        </>
      ) : null}
    </div>
  );
}

function OverlayStatusIndicator({ status }: { status: OverlayStatus }) {
  const { kind, phase } = status;
  if (kind === 'failed') {
    return <span className="size-3.5 rounded-full bg-accent-red" />;
  }

  if (kind === 'copied') {
    return <span className="size-3.5 rounded-full bg-accent-green" />;
  }

  if (kind === 'audioNotice' || phase === 'no_speech' || phase === 'cancelled') {
    return <span className="size-3.5 rounded-full bg-accent-amber" />;
  }

  if (phase === 'listening') {
    return <ListeningWave />;
  }

  return (
    <span className="size-4 animate-spin-ring rounded-full border-2 border-text-tertiary/20 border-t-text-primary" />
  );
}

function ListeningWave() {
  return (
    <div className="flex h-3.5 items-center gap-0.75" aria-hidden="true">
      <span className="h-2 w-1 animate-wave rounded-full bg-text-primary" />
      <span className="h-3 w-1 animate-wave rounded-full bg-text-primary [animation-delay:0.12s]" />
      <span className="h-3.5 w-1 animate-wave rounded-full bg-text-primary [animation-delay:0.24s]" />
      <span className="h-2.5 w-1 animate-wave rounded-full bg-text-primary [animation-delay:0.36s]" />
    </div>
  );
}

function OverlayRetryButton({
  'aria-label': ariaLabel,
  onClick,
  retrying,
  className = '',
}: {
  'aria-label': string;
  onClick: () => void;
  retrying: boolean;
  className?: string;
}) {
  return (
    <button
      type="button"
      className={`flex shrink-0 items-center justify-center rounded-full border border-white/8 bg-white/6 text-text-secondary transition-[background-color,color,transform] duration-200 ease-out hover:scale-105 hover:bg-white/10 hover:text-text-primary active:scale-95 disabled:cursor-not-allowed disabled:opacity-60 ${className}`}
      aria-label={ariaLabel}
      onClick={onClick}
      disabled={retrying}
    >
      <RefreshCcw size={14} className={retrying ? 'animate-spin' : undefined} />
    </button>
  );
}

function OverlayCloseButton({
  'aria-label': ariaLabel,
  onClick,
  className = '',
}: {
  'aria-label': string;
  onClick: () => void;
  className?: string;
}) {
  return (
    <button
      type="button"
      className={`flex shrink-0 items-center justify-center rounded-full border border-white/8 bg-white/6 leading-none text-text-secondary transition-[background-color,color,transform] duration-200 ease-out hover:scale-105 hover:bg-accent-red/18 hover:text-accent-red active:scale-95 ${className}`}
      aria-label={ariaLabel}
      onClick={onClick}
    >
      &#215;
    </button>
  );
}

function RuleSwitcherContent({
  mode,
  rulePresets,
  activeRulePresetId,
  pendingRulePresetId,
  selectedRulePresetId,
  message,
  onSelect,
  onClose,
}: {
  mode: 'selecting' | 'selected' | 'disabled';
  rulePresets: Array<{ id: string; title: string; description: string }>;
  activeRulePresetId: string | null;
  pendingRulePresetId: string | null;
  selectedRulePresetId: string | null;
  message: string | null;
  onSelect: (rulePresetId: string) => void;
  onClose: () => void;
}) {
  if (mode === 'disabled') {
    return (
      <div className="grid gap-1 px-5 py-4 text-center">
        <h2 className="m-0 font-display text-base font-semibold tracking-[-0.02em] text-accent-amber">
          Polishing is disabled
        </h2>
        <p className="m-0 text-sm text-text-secondary">
          {message ?? "Can't switch rules while the prose engine is unplugged."}
        </p>
        <p className="m-0 text-xs text-text-tertiary">
          Enable polishing in Settings to wake it back up.
        </p>
      </div>
    );
  }

  if (mode === 'selected') {
    const selected = rulePresets.find((preset) => preset.id === selectedRulePresetId);
    return (
      <div className="flex items-center justify-center gap-3 px-5 py-4">
        <span className="flex size-9 items-center justify-center rounded-full bg-accent-green/14 text-accent-green">
          ✓
        </span>
        <div className="text-left">
          <h2 className="m-0 font-display text-base font-semibold tracking-[-0.02em] text-text-primary">
            {message ?? `${selected?.title ?? 'Rule'} selected`}
          </h2>
          <p className="m-0 text-sm text-text-tertiary">
            Linting your sentences with unreasonable confidence.
          </p>
        </div>
      </div>
    );
  }

  return (
    <div className="px-5 py-4">
      <div className="mb-3 flex items-end justify-between gap-4">
        <div>
          <h2 className="m-0 font-display text-base font-semibold tracking-[-0.02em] text-text-primary">
            Choose writing rule
          </h2>
          <p className="m-0 text-xs text-text-tertiary">
            Press 1-{rulePresets.length} or click a card.
          </p>
        </div>
        <OverlayCloseButton
          aria-label="Close rule switcher"
          onClick={onClose}
          className="size-7 text-[1.15rem]"
        />
      </div>
      <div className="grid grid-cols-[repeat(auto-fit,minmax(11.5rem,1fr))] gap-2.5">
        {rulePresets.map((rulePreset, index) => {
          const active = rulePreset.id === activeRulePresetId;
          const pending = rulePreset.id === pendingRulePresetId;
          return (
            <button
              key={rulePreset.id}
              type="button"
              className={`grid min-h-24 grid-cols-[auto_minmax(0,1fr)] gap-2 rounded-2xl border p-3 text-left transition-[transform,background-color,border-color] duration-200 ease-out hover:-translate-y-0.5 active:scale-[0.98] ${pending ? 'border-accent-blue/45 bg-accent-blue/12' : active ? 'border-accent-green/45 bg-accent-green/12' : 'border-white/7 bg-white/5 hover:border-accent-blue/35 hover:bg-accent-blue/10'}`}
              onClick={() => onSelect(rulePreset.id)}
            >
              <span
                className={`flex size-7 items-center justify-center rounded-xl border font-display text-sm font-bold transition-[background-color,border-color,color] duration-200 ease-out ${pending ? 'border-accent-blue/35 bg-accent-blue/14 text-accent-blue' : 'border-white/10 bg-canvas-subtle text-text-primary'}`}
              >
                {pending ? '✓' : index + 1}
              </span>
              <span className="min-w-0">
                <span className="flex items-center gap-1.5">
                  <span className="truncate text-sm font-semibold text-text-primary">
                    {rulePreset.title}
                  </span>
                  {pending && <span className="shrink-0 text-xs text-accent-blue">Selected</span>}
                  {active && !pending && (
                    <span className="shrink-0 text-xs text-accent-green">Active</span>
                  )}
                </span>
                <span className="mt-1 line-clamp-2 text-xs leading-snug text-text-tertiary">
                  {rulePreset.description}
                </span>
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
}
