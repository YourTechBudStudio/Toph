import { X } from 'lucide-react';
import type { ReactNode } from 'react';

import type { AppUpdateState } from '@toph/desktop-contracts';

import {
  clampUpdatePercent,
  formatUpdatePercent,
  getUpdateDismissalKey,
} from './use-update-pill-visibility';

export const UPDATE_FLOATING_PILL_ID = 'home-update-pill';

const ctaBaseClass =
  'inline-flex cursor-pointer items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-semibold whitespace-nowrap transition-[transform,border-color,background-color,color,opacity] duration-150 ease-out hover:-translate-y-px disabled:cursor-default disabled:opacity-85 disabled:hover:translate-y-0';

export function UpdateFloatingPill({
  update,
  onDownload,
  onRestart,
  onOpenLinuxSteps,
  onDismiss,
}: {
  update: AppUpdateState;
  onDownload: () => void;
  onRestart: () => void;
  onOpenLinuxSteps: () => void;
  onDismiss: () => void;
}) {
  if (getUpdateDismissalKey(update) === null) {
    return null;
  }

  let ringClass = 'ring-accent-green/35';
  let dotClass = 'bg-accent-green';
  let label = '';
  let actionButton: ReactNode = null;
  let progressPercent: number | null = null;

  if (update.kind === 'ready_to_restart') {
    ringClass = 'ring-accent-green/35';
    dotClass = 'bg-accent-green';
    label = `Toph v${update.version} ready`;
    actionButton = (
      <button
        type="button"
        className={`${ctaBaseClass} border-accent-green/50 bg-accent-green/20 text-[#c7f0ba] hover:bg-accent-green/28`}
        onClick={onRestart}
      >
        Restart to update
      </button>
    );
  } else if (update.kind === 'available') {
    ringClass = 'ring-accent-blue/35';
    dotClass = 'bg-accent-blue';
    label = `Toph v${update.version} available`;
    actionButton = (
      <button
        type="button"
        className={`${ctaBaseClass} border-accent-blue/45 bg-accent-blue/18 text-[#b4cdfa] hover:bg-accent-blue/26`}
        onClick={onDownload}
      >
        Download v{update.version}
      </button>
    );
  } else if (update.kind === 'downloading') {
    const percent = clampUpdatePercent(update.percent);
    ringClass = 'ring-accent-blue/35';
    dotClass = 'bg-accent-blue';
    label = `Downloading v${update.version}`;
    progressPercent = percent;
    actionButton = (
      <button
        type="button"
        className={`${ctaBaseClass} border-accent-blue/45 bg-accent-blue/18 text-[#b4cdfa]`}
        disabled
        aria-label={`Downloading ${formatUpdatePercent(update.percent)}`}
      >
        <span
          aria-hidden="true"
          className="inline-block size-2.5 animate-spin-ring rounded-full border-[1.5px] border-current border-t-transparent"
        />
        {formatUpdatePercent(update.percent)}
      </button>
    );
  } else if (update.kind === 'linux_fallback') {
    ringClass = 'ring-accent-amber/35';
    dotClass = 'bg-accent-amber';
    label = update.version ? `v${update.version} needs Linux setup` : 'Manual Linux update needed';
    actionButton = (
      <button
        type="button"
        className={`${ctaBaseClass} border-accent-amber/45 bg-accent-amber/18 text-[#f9c4a6] hover:bg-accent-amber/26`}
        onClick={onOpenLinuxSteps}
      >
        Open Linux update steps
      </button>
    );
  }

  return (
    <div
      id={UPDATE_FLOATING_PILL_ID}
      role="region"
      aria-label="App update"
      className="pointer-events-none absolute right-0 bottom-10 left-0 z-30 flex justify-center px-5"
    >
      <div
        className={`pointer-events-auto relative inline-flex animate-rule-switcher-content-enter items-center gap-2.5 overflow-hidden rounded-full bg-[#2a2e41]/94 py-1.5 pr-2.5 pl-4 shadow-[0_14px_36px_rgba(0,0,0,0.5)] ring-1 backdrop-blur-xl ${ringClass}`}
      >
        <span className="inline-flex items-center gap-2 text-[0.84rem] font-medium text-text-primary">
          <span aria-hidden="true" className={`size-1.75 shrink-0 rounded-full ${dotClass}`} />
          {label}
        </span>

        {actionButton}

        <button
          type="button"
          onClick={onDismiss}
          title="Minimize to status bar"
          aria-label="Minimize update banner"
          className="inline-flex size-5.5 cursor-pointer items-center justify-center rounded-full text-text-tertiary transition-colors duration-150 hover:bg-white/9 hover:text-text-primary"
        >
          <X size={12} aria-hidden="true" />
        </button>

        {progressPercent !== null && (
          <div
            aria-hidden="true"
            className="absolute right-0 bottom-0 left-0 h-[2.5px] bg-accent-blue/14"
          >
            <div
              className="h-full bg-accent-blue transition-[width] duration-200 ease-out"
              style={{ width: `${progressPercent}%` }}
            />
          </div>
        )}
      </div>
    </div>
  );
}
