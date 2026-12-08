import { ArrowUp, Check, Download, RefreshCw } from 'lucide-react';

import type { AppUpdateState, DictationPhase } from '@toph/desktop-contracts';

import { UPDATE_FLOATING_PILL_ID } from './update-floating-pill';
import { formatUpdatePercent } from './use-update-pill-visibility';

function formatPhaseLabel(phase: DictationPhase): string {
  if (phase === 'listening') return 'Listening...';
  if (phase === 'transcribing') return 'Transcribing...';
  if (phase === 'polishing') return 'Polishing...';
  if (phase === 'copied') return 'Transcription copied';
  if (phase === 'no_speech') return 'No speech detected';
  if (phase === 'cancelled') return 'Cancelled';
  if (phase === 'failed') return 'Recording failed';
  return 'Ready';
}

function phaseDotClass(phase: DictationPhase): string {
  if (phase === 'listening' || phase === 'transcribing' || phase === 'polishing') {
    return 'bg-accent-blue';
  }
  if (phase === 'failed') {
    return 'bg-accent-red';
  }
  if (phase === 'no_speech' || phase === 'cancelled') {
    return 'bg-accent-amber';
  }
  return 'bg-accent-green/85';
}

function StatusBarDivider() {
  return <span aria-hidden="true" className="h-3 w-px self-center bg-white/7" />;
}

const segmentBaseClass =
  'inline-flex h-full items-center gap-1.5 px-2 text-[11.5px] whitespace-nowrap transition-colors duration-150';

function StatusBarUpdateSegment({
  update,
  pillOpen,
  onCheckForUpdates,
  onToggleUpdatePill,
}: {
  update: AppUpdateState;
  pillOpen: boolean;
  onCheckForUpdates: () => void;
  onToggleUpdatePill: () => void;
}) {
  const toggleTitle = pillOpen ? 'Minimize update banner' : 'Show update details';
  const toggleControls = pillOpen ? UPDATE_FLOATING_PILL_ID : undefined;

  if (update.kind === 'checking') {
    return (
      <span className={`${segmentBaseClass} text-text-tertiary`}>
        <span
          aria-hidden="true"
          className="inline-block size-2.5 animate-spin-ring rounded-full border-[1.5px] border-current border-t-transparent"
        />
        Checking…
      </span>
    );
  }

  if (update.kind === 'up_to_date') {
    return (
      <span className={`${segmentBaseClass} text-accent-green`}>
        <Check size={11} aria-hidden="true" />
        Toph is up to date
      </span>
    );
  }

  if (update.kind === 'failed') {
    return <span className={`${segmentBaseClass} text-accent-red`}>{update.message}</span>;
  }

  if (update.kind === 'available') {
    return (
      <button
        type="button"
        onClick={onToggleUpdatePill}
        aria-expanded={pillOpen}
        aria-controls={toggleControls}
        title={toggleTitle}
        className={`${segmentBaseClass} cursor-pointer text-accent-blue hover:bg-accent-blue/14 hover:text-[#b4cdfa]`}
      >
        <Download size={11} aria-hidden="true" />v{update.version} available
      </button>
    );
  }

  if (update.kind === 'downloading') {
    return (
      <button
        type="button"
        onClick={onToggleUpdatePill}
        aria-expanded={pillOpen}
        aria-controls={toggleControls}
        title={toggleTitle}
        className={`${segmentBaseClass} cursor-pointer text-accent-blue hover:bg-accent-blue/14 hover:text-[#b4cdfa]`}
      >
        <span
          aria-hidden="true"
          className="inline-block size-2.5 animate-spin-ring rounded-full border-[1.5px] border-current border-t-transparent"
        />
        Downloading {formatUpdatePercent(update.percent)}
      </button>
    );
  }

  if (update.kind === 'ready_to_restart') {
    return (
      <button
        type="button"
        onClick={onToggleUpdatePill}
        aria-expanded={pillOpen}
        aria-controls={toggleControls}
        title={toggleTitle}
        className={`${segmentBaseClass} cursor-pointer text-accent-green hover:bg-accent-green/14 hover:text-[#c7f0ba]`}
      >
        <ArrowUp size={11} aria-hidden="true" />
        Restart to update
      </button>
    );
  }

  if (update.kind === 'linux_fallback') {
    return (
      <button
        type="button"
        onClick={onToggleUpdatePill}
        aria-expanded={pillOpen}
        aria-controls={toggleControls}
        title={toggleTitle}
        className={`${segmentBaseClass} cursor-pointer text-accent-amber hover:bg-accent-amber/14 hover:text-[#f9c4a6]`}
      >
        Linux update steps
      </button>
    );
  }

  return (
    <button
      type="button"
      onClick={onCheckForUpdates}
      className={`${segmentBaseClass} cursor-pointer text-text-secondary hover:bg-white/7 hover:text-text-primary`}
    >
      <RefreshCw size={11} aria-hidden="true" />
      Check for updates
    </button>
  );
}

export function HomeStatusBar({
  phase,
  version,
  update,
  pillOpen,
  onCheckForUpdates,
  onToggleUpdatePill,
}: {
  phase: DictationPhase;
  version: string;
  update: AppUpdateState;
  pillOpen: boolean;
  onCheckForUpdates: () => void;
  onToggleUpdatePill: () => void;
}) {
  return (
    <footer className="relative z-20 flex h-6.5 shrink-0 items-stretch justify-between gap-3 border-t border-white/7 bg-[#1e2030]/94 px-2 text-[11.5px] text-text-tertiary backdrop-blur-md select-none">
      <div className="flex min-w-0 items-stretch">
        <span className={`${segmentBaseClass} truncate text-text-tertiary`}>
          Audio retained for up to 100 items or 7 days
        </span>
      </div>

      <div className="flex shrink-0 items-stretch gap-0.5">
        <span className={`${segmentBaseClass} text-text-tertiary`}>
          <span aria-hidden="true" className={`size-1.5 rounded-full ${phaseDotClass(phase)}`} />
          {formatPhaseLabel(phase)}
        </span>
        <StatusBarDivider />
        <span className={`${segmentBaseClass} text-text-secondary`}>v{version}</span>
        <StatusBarDivider />
        <StatusBarUpdateSegment
          update={update}
          pillOpen={pillOpen}
          onCheckForUpdates={onCheckForUpdates}
          onToggleUpdatePill={onToggleUpdatePill}
        />
      </div>
    </footer>
  );
}
