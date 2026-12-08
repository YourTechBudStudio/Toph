import { useCallback, useState } from 'react';

import type { AppUpdateState } from '@toph/desktop-contracts';

export function clampUpdatePercent(percent: number): number {
  return Math.max(0, Math.min(100, Math.round(percent)));
}

export function formatUpdatePercent(percent: number): string {
  return `${clampUpdatePercent(percent)}%`;
}

/**
 * Groups `available` and `downloading` for the same version under one dismissal key so
 * background retry cycles (`available -> checking -> available -> downloading -> available`)
 * do not repeatedly re-open a pill the user already dismissed, while transitioning to a new
 * user-actionable milestone (`ready_to_restart`) or version automatically surfaces it again.
 */
export function getUpdateDismissalKey(update: AppUpdateState): string | null {
  if (update.kind === 'available' || update.kind === 'downloading') {
    return `pending:${update.version}`;
  }
  if (update.kind === 'ready_to_restart') {
    return `ready_to_restart:${update.version}`;
  }
  if (update.kind === 'linux_fallback') {
    return `linux_fallback:${update.version ?? 'unknown'}`;
  }
  return null;
}

export function useUpdatePillVisibility(update: AppUpdateState | null) {
  const [dismissedKey, setDismissedKey] = useState<string | null>(null);
  const activeKey = update ? getUpdateDismissalKey(update) : null;
  const isOpen = activeKey !== null && dismissedKey !== activeKey;

  const dismiss = useCallback(() => {
    if (activeKey !== null) {
      setDismissedKey(activeKey);
    }
  }, [activeKey]);

  const toggle = useCallback(() => {
    if (activeKey === null) {
      return;
    }
    setDismissedKey((current) => (current === activeKey ? null : activeKey));
  }, [activeKey]);

  const clearDismissal = useCallback(() => {
    setDismissedKey(null);
  }, []);

  return {
    isOpen,
    dismiss,
    toggle,
    clearDismissal,
  };
}
