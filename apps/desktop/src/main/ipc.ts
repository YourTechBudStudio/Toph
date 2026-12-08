import { ipcMain } from 'electron';

import {
  DESKTOP_IPC_CHANNELS,
  isShortcutChord,
  MAX_HISTORY_PAGE_LIMIT,
  PERMISSION_REQUIREMENT_IDS,
  PROVIDER_IDS,
  PROVIDER_SETTINGS_GROUPS,
  SYSTEM_DEFAULT_AUDIO_DEVICE_ID,
  validateShortcutChord,
  type AppState,
  type AudioDevicePreference,
  type DictionaryEntryDraft,
  type HistoryCursor,
  type HistoryPageRequest,
  type HistoryPageResponse,
  type OverlaySize,
  type PermissionRequirementId,
  type PolishRulePresetDraft,
  type ProviderFieldValue,
  type ProviderId,
  type ProviderSettingsGroup,
  type ShortcutChord,
  type WindowBounds,
  type WindowPosition,
} from '@toph/desktop-contracts';

import type { ProviderRegistry } from './providers/provider-registry';

function isPermissionRequirementId(value: unknown): value is PermissionRequirementId {
  return (
    typeof value === 'string' &&
    PERMISSION_REQUIREMENT_IDS.includes(value as PermissionRequirementId)
  );
}

function isProviderId(value: unknown): value is ProviderId {
  return typeof value === 'string' && PROVIDER_IDS.includes(value as ProviderId);
}

function isProviderSettingsGroup(value: unknown): value is ProviderSettingsGroup {
  return (
    typeof value === 'string' && PROVIDER_SETTINGS_GROUPS.includes(value as ProviderSettingsGroup)
  );
}

function isStringRecord(value: unknown): value is Record<string, string> {
  return (
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value) &&
    Object.values(value).every((entry) => typeof entry === 'string')
  );
}

function isWindowPosition(value: unknown): value is WindowPosition {
  return (
    typeof value === 'object' &&
    value !== null &&
    Number.isFinite((value as WindowPosition).x) &&
    Number.isFinite((value as WindowPosition).y)
  );
}

function isAudioDevicePreference(value: unknown): value is AudioDevicePreference {
  if (typeof value !== 'object' || value === null) {
    return false;
  }

  const preference = value as Partial<AudioDevicePreference>;
  return (
    typeof preference.id === 'string' &&
    preference.id.trim().length > 0 &&
    (preference.id === SYSTEM_DEFAULT_AUDIO_DEVICE_ID || preference.id.trim().length > 0) &&
    (typeof preference.label === 'string' || preference.label === null)
  );
}

function isPolishRulePresetDraft(value: unknown): value is PolishRulePresetDraft {
  if (typeof value !== 'object' || value === null) {
    return false;
  }

  const draft = value as Partial<PolishRulePresetDraft>;
  return (
    typeof draft.title === 'string' &&
    typeof draft.description === 'string' &&
    typeof draft.body === 'string'
  );
}

function isDictionaryEntryDraft(value: unknown): value is DictionaryEntryDraft {
  if (typeof value !== 'object' || value === null) {
    return false;
  }

  const draft = value as Partial<DictionaryEntryDraft>;
  return (
    typeof draft.term === 'string' &&
    (typeof draft.hint === 'string' || draft.hint === null) &&
    typeof draft.enabled === 'boolean'
  );
}

function parseHistoryPageRequest(value: unknown): HistoryPageRequest | null {
  if (value === undefined) {
    return {};
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return null;
  }

  const candidate = value as Record<string, unknown>;
  const parsed: HistoryPageRequest = {};

  if (candidate.limit !== undefined) {
    if (
      typeof candidate.limit !== 'number' ||
      !Number.isFinite(candidate.limit) ||
      candidate.limit < 1
    ) {
      return null;
    }
    parsed.limit = Math.min(MAX_HISTORY_PAGE_LIMIT, Math.trunc(candidate.limit));
  }

  if (candidate.cursor !== undefined && candidate.cursor !== null) {
    if (typeof candidate.cursor !== 'object' || Array.isArray(candidate.cursor)) {
      return null;
    }
    const cursor = candidate.cursor as Partial<HistoryCursor>;
    if (
      typeof cursor.sortTimestamp !== 'number' ||
      !Number.isFinite(cursor.sortTimestamp) ||
      typeof cursor.id !== 'string' ||
      cursor.id.trim().length === 0
    ) {
      return null;
    }
    parsed.cursor = { sortTimestamp: cursor.sortTimestamp, id: cursor.id };
  } else if (candidate.cursor === null) {
    parsed.cursor = null;
  }

  if (candidate.query !== undefined) {
    if (typeof candidate.query !== 'string') {
      return null;
    }
    parsed.query = candidate.query;
  }

  return parsed;
}

export function registerDesktopIpc(options: {
  /** Used to validate provider setting writes against what the provider actually declares. */
  providerRegistry: Pick<ProviderRegistry, 'get'>;
  getState: () => AppState;
  toggleCapture: () => Promise<void>;
  cancelCapture: () => Promise<void>;
  resizeOverlay: (size: OverlaySize) => void;
  showSettings: () => void;
  hideSettings: () => void;
  minimizeSettings: () => void;
  toggleSettingsMaximized: () => void;
  getSettingsBounds: () => WindowBounds | null;
  moveSettings: (position: WindowPosition) => void;
  installShortcut: (chord: ShortcutChord) => Promise<void>;
  installRuleSwitcherShortcut: (chord: ShortcutChord) => Promise<void>;
  suspendShortcut: () => Promise<void>;
  resumeShortcut: () => Promise<void>;
  openRuleSwitcher: () => Promise<void>;
  closeRuleSwitcher: () => Promise<void>;
  selectRuleSwitcherPreset: (rulePresetId: string) => Promise<void>;
  connectProvider: (providerId: ProviderId, input?: Record<string, string>) => Promise<void>;
  submitProviderAuthorization: (providerId: ProviderId, input: string) => Promise<void>;
  removeProvider: (providerId: ProviderId) => Promise<void>;
  refreshProviders: () => Promise<void>;
  setTranscriptionProvider: (providerId: ProviderId) => Promise<void>;
  setInferenceProvider: (providerId: ProviderId) => Promise<void>;
  setProviderSetting: (
    providerId: ProviderId,
    group: ProviderSettingsGroup,
    key: string,
    value: ProviderFieldValue,
  ) => Promise<void>;
  setAudioInputDevice: (device: AudioDevicePreference) => Promise<void>;
  setAudioOutputDevice: (device: AudioDevicePreference) => Promise<void>;
  setPolishEnabled: (enabled: boolean) => Promise<void>;
  setTypingWpm: (typingWpm: number) => Promise<void>;
  setActivePolishRulePreset: (rulePresetId: string) => Promise<void>;
  createPolishRulePreset: (draft: PolishRulePresetDraft) => Promise<void>;
  updatePolishRulePreset: (id: string, draft: PolishRulePresetDraft) => Promise<void>;
  deletePolishRulePreset: (id: string) => Promise<void>;
  duplicatePolishRulePreset: (id: string) => Promise<void>;
  reorderPolishRulePresets: (ids: string[]) => Promise<void>;
  createDictionaryEntry: (draft: DictionaryEntryDraft) => Promise<void>;
  updateDictionaryEntry: (id: string, draft: DictionaryEntryDraft) => Promise<void>;
  deleteDictionaryEntry: (id: string) => Promise<void>;
  performPermissionAction: (permissionId: PermissionRequirementId) => Promise<void>;
  refreshPermissions: () => Promise<void>;
  listHistory: (request?: HistoryPageRequest) => Promise<HistoryPageResponse>;
  rerunSession: (sessionId: string) => Promise<void>;
  deleteSession: (sessionId: string) => Promise<void>;
  checkForUpdates: () => Promise<void>;
  downloadUpdate: () => Promise<void>;
  restartToUpdate: () => Promise<void>;
  dismissUpdateNotice: () => Promise<void>;
  openUpdateReadme: () => Promise<void>;
  quit: () => void;
}) {
  ipcMain.handle(DESKTOP_IPC_CHANNELS.subscribeState, (event) => {
    event.sender.send(DESKTOP_IPC_CHANNELS.state, options.getState());
  });
  ipcMain.handle(DESKTOP_IPC_CHANNELS.toggleCapture, async () => {
    await options.toggleCapture();
  });
  ipcMain.handle(DESKTOP_IPC_CHANNELS.cancelCapture, async () => {
    await options.cancelCapture();
  });
  ipcMain.handle(DESKTOP_IPC_CHANNELS.resizeOverlay, async (_event, size: unknown) => {
    if (
      typeof size !== 'object' ||
      size === null ||
      !Number.isFinite((size as OverlaySize).width) ||
      !Number.isFinite((size as OverlaySize).height)
    ) {
      throw new Error('Invalid overlay size.');
    }

    options.resizeOverlay(size as OverlaySize);
  });
  ipcMain.handle(DESKTOP_IPC_CHANNELS.showSettings, async () => {
    options.showSettings();
  });
  ipcMain.handle(DESKTOP_IPC_CHANNELS.hideSettings, async () => {
    options.hideSettings();
  });
  ipcMain.handle(DESKTOP_IPC_CHANNELS.minimizeSettings, async () => {
    options.minimizeSettings();
  });
  ipcMain.handle(DESKTOP_IPC_CHANNELS.toggleSettingsMaximized, async () => {
    options.toggleSettingsMaximized();
  });
  ipcMain.handle(DESKTOP_IPC_CHANNELS.getSettingsWindowBounds, async () =>
    options.getSettingsBounds(),
  );
  ipcMain.handle(DESKTOP_IPC_CHANNELS.moveSettingsWindow, async (_event, position: unknown) => {
    if (!isWindowPosition(position)) {
      throw new Error('Invalid window position.');
    }

    options.moveSettings(position);
  });
  ipcMain.handle(DESKTOP_IPC_CHANNELS.installShortcut, async (_event, chord: unknown) => {
    if (!isShortcutChord(chord)) {
      throw new Error('Invalid shortcut.');
    }

    const validation = validateShortcutChord(chord);
    if (!validation.valid) {
      throw new Error('Invalid shortcut.');
    }

    await options.installShortcut(validation.chord);
  });
  ipcMain.handle(
    DESKTOP_IPC_CHANNELS.installRuleSwitcherShortcut,
    async (_event, chord: unknown) => {
      if (!isShortcutChord(chord)) {
        throw new Error('Invalid shortcut.');
      }

      const validation = validateShortcutChord(chord);
      if (!validation.valid) {
        throw new Error('Invalid shortcut.');
      }

      await options.installRuleSwitcherShortcut(validation.chord);
    },
  );
  ipcMain.handle(DESKTOP_IPC_CHANNELS.suspendShortcut, async () => {
    await options.suspendShortcut();
  });
  ipcMain.handle(DESKTOP_IPC_CHANNELS.resumeShortcut, async () => {
    await options.resumeShortcut();
  });
  ipcMain.handle(DESKTOP_IPC_CHANNELS.openRuleSwitcher, async () => {
    await options.openRuleSwitcher();
  });
  ipcMain.handle(DESKTOP_IPC_CHANNELS.closeRuleSwitcher, async () => {
    await options.closeRuleSwitcher();
  });
  ipcMain.handle(
    DESKTOP_IPC_CHANNELS.selectRuleSwitcherPreset,
    async (_event, rulePresetId: unknown) => {
      if (typeof rulePresetId !== 'string' || rulePresetId.trim().length === 0) {
        throw new Error('Invalid Polish rule preset.');
      }

      await options.selectRuleSwitcherPreset(rulePresetId);
    },
  );
  ipcMain.handle(
    DESKTOP_IPC_CHANNELS.connectProvider,
    async (_event, providerId: unknown, input: unknown) => {
      if (!isProviderId(providerId)) {
        throw new Error('Unknown provider.');
      }
      if (input !== undefined && !isStringRecord(input)) {
        throw new Error('Invalid provider connection input.');
      }

      await options.connectProvider(providerId, input);
    },
  );
  ipcMain.handle(
    DESKTOP_IPC_CHANNELS.submitProviderAuthorization,
    async (_event, providerId: unknown, input: unknown) => {
      if (!isProviderId(providerId) || typeof input !== 'string') {
        throw new Error('Unknown provider authorization request.');
      }

      await options.submitProviderAuthorization(providerId, input);
    },
  );
  ipcMain.handle(DESKTOP_IPC_CHANNELS.removeProvider, async (_event, providerId: unknown) => {
    if (!isProviderId(providerId)) {
      throw new Error('Unknown provider.');
    }

    await options.removeProvider(providerId);
  });
  ipcMain.handle(DESKTOP_IPC_CHANNELS.refreshProviders, async () => {
    await options.refreshProviders();
  });
  ipcMain.handle(
    DESKTOP_IPC_CHANNELS.setTranscriptionProvider,
    async (_event, providerId: unknown) => {
      if (!isProviderId(providerId)) {
        throw new Error('Unknown transcription provider.');
      }
      await options.setTranscriptionProvider(providerId);
    },
  );
  ipcMain.handle(DESKTOP_IPC_CHANNELS.setInferenceProvider, async (_event, providerId: unknown) => {
    if (!isProviderId(providerId)) {
      throw new Error('Unknown inference provider.');
    }
    await options.setInferenceProvider(providerId);
  });
  ipcMain.handle(
    DESKTOP_IPC_CHANNELS.setProviderSetting,
    async (_event, providerId: unknown, group: unknown, key: unknown, value: unknown) => {
      if (!isProviderId(providerId)) {
        throw new Error('Unknown provider.');
      }
      if (!isProviderSettingsGroup(group) || typeof key !== 'string') {
        throw new Error('Unknown provider setting.');
      }

      // Validated against the declaration rather than the stored settings, so a renderer can never
      // write a key or a value kind the provider does not declare.
      const field = options.providerRegistry
        .get(providerId)
        ?.settingsFields[group].find((candidate) => candidate.key === key);
      if (!field) {
        throw new Error(`Provider "${providerId}" declares no "${key}" setting in "${group}".`);
      }
      if (field.kind === 'toggle') {
        if (typeof value !== 'boolean') {
          throw new Error(`Invalid value for provider setting "${key}".`);
        }
      } else if (typeof value !== 'string') {
        throw new Error(`Invalid value for provider setting "${key}".`);
      }

      await options.setProviderSetting(providerId, group, key, value);
    },
  );
  ipcMain.handle(DESKTOP_IPC_CHANNELS.setAudioInputDevice, async (_event, device: unknown) => {
    if (!isAudioDevicePreference(device)) {
      throw new Error('Invalid audio input device.');
    }
    await options.setAudioInputDevice(device);
  });
  ipcMain.handle(DESKTOP_IPC_CHANNELS.setAudioOutputDevice, async (_event, device: unknown) => {
    if (!isAudioDevicePreference(device)) {
      throw new Error('Invalid audio output device.');
    }
    await options.setAudioOutputDevice(device);
  });
  ipcMain.handle(DESKTOP_IPC_CHANNELS.setPolishEnabled, async (_event, enabled: unknown) => {
    if (typeof enabled !== 'boolean') {
      throw new Error('Invalid Polish enabled setting.');
    }

    await options.setPolishEnabled(enabled);
  });
  ipcMain.handle(DESKTOP_IPC_CHANNELS.setTypingWpm, async (_event, typingWpm: unknown) => {
    if (
      typeof typingWpm !== 'number' ||
      !Number.isFinite(typingWpm) ||
      typingWpm < 20 ||
      typingWpm > 200
    ) {
      throw new Error('Invalid typing speed.');
    }

    await options.setTypingWpm(Math.round(typingWpm));
  });
  ipcMain.handle(
    DESKTOP_IPC_CHANNELS.setActivePolishRulePreset,
    async (_event, rulePresetId: unknown) => {
      if (typeof rulePresetId !== 'string' || rulePresetId.trim().length === 0) {
        throw new Error('Invalid Polish rule preset.');
      }

      await options.setActivePolishRulePreset(rulePresetId);
    },
  );
  ipcMain.handle(DESKTOP_IPC_CHANNELS.createPolishRulePreset, async (_event, draft: unknown) => {
    if (!isPolishRulePresetDraft(draft)) {
      throw new Error('Invalid Polish rule preset.');
    }

    await options.createPolishRulePreset(draft);
  });
  ipcMain.handle(
    DESKTOP_IPC_CHANNELS.updatePolishRulePreset,
    async (_event, id: unknown, draft: unknown) => {
      if (typeof id !== 'string' || id.trim().length === 0 || !isPolishRulePresetDraft(draft)) {
        throw new Error('Invalid Polish rule preset.');
      }

      await options.updatePolishRulePreset(id, draft);
    },
  );
  ipcMain.handle(DESKTOP_IPC_CHANNELS.deletePolishRulePreset, async (_event, id: unknown) => {
    if (typeof id !== 'string' || id.trim().length === 0) {
      throw new Error('Invalid Polish rule preset.');
    }

    await options.deletePolishRulePreset(id);
  });
  ipcMain.handle(DESKTOP_IPC_CHANNELS.duplicatePolishRulePreset, async (_event, id: unknown) => {
    if (typeof id !== 'string' || id.trim().length === 0) {
      throw new Error('Invalid Polish rule preset.');
    }

    await options.duplicatePolishRulePreset(id);
  });
  ipcMain.handle(DESKTOP_IPC_CHANNELS.reorderPolishRulePresets, async (_event, ids: unknown) => {
    if (!Array.isArray(ids) || !ids.every((id) => typeof id === 'string' && id.trim().length > 0)) {
      throw new Error('Invalid Polish rule order.');
    }

    await options.reorderPolishRulePresets(ids);
  });
  ipcMain.handle(DESKTOP_IPC_CHANNELS.createDictionaryEntry, async (_event, draft: unknown) => {
    if (!isDictionaryEntryDraft(draft)) {
      throw new Error('Invalid dictionary entry.');
    }

    await options.createDictionaryEntry(draft);
  });
  ipcMain.handle(
    DESKTOP_IPC_CHANNELS.updateDictionaryEntry,
    async (_event, id: unknown, draft: unknown) => {
      if (typeof id !== 'string' || id.trim().length === 0 || !isDictionaryEntryDraft(draft)) {
        throw new Error('Invalid dictionary entry.');
      }

      await options.updateDictionaryEntry(id, draft);
    },
  );
  ipcMain.handle(DESKTOP_IPC_CHANNELS.deleteDictionaryEntry, async (_event, id: unknown) => {
    if (typeof id !== 'string' || id.trim().length === 0) {
      throw new Error('Invalid dictionary entry.');
    }

    await options.deleteDictionaryEntry(id);
  });
  ipcMain.handle(
    DESKTOP_IPC_CHANNELS.performPermissionAction,
    async (_event, permissionId: unknown) => {
      if (!isPermissionRequirementId(permissionId)) {
        throw new Error('Unknown permission action.');
      }

      await options.performPermissionAction(permissionId);
    },
  );
  ipcMain.handle(DESKTOP_IPC_CHANNELS.refreshPermissions, async () => {
    await options.refreshPermissions();
  });
  ipcMain.handle(DESKTOP_IPC_CHANNELS.listHistory, async (_event, request: unknown) => {
    const parsed = parseHistoryPageRequest(request);
    if (!parsed) {
      throw new Error('Invalid history query.');
    }

    return options.listHistory(parsed);
  });
  ipcMain.handle(DESKTOP_IPC_CHANNELS.rerunSession, async (_event, sessionId: unknown) => {
    if (typeof sessionId !== 'string' || sessionId.trim().length === 0) {
      throw new Error('Invalid session.');
    }

    await options.rerunSession(sessionId);
  });
  ipcMain.handle(DESKTOP_IPC_CHANNELS.deleteSession, async (_event, sessionId: unknown) => {
    if (typeof sessionId !== 'string' || sessionId.trim().length === 0) {
      throw new Error('Invalid session.');
    }

    await options.deleteSession(sessionId);
  });
  ipcMain.handle(DESKTOP_IPC_CHANNELS.checkForUpdates, async () => {
    await options.checkForUpdates();
  });
  ipcMain.handle(DESKTOP_IPC_CHANNELS.downloadUpdate, async () => {
    await options.downloadUpdate();
  });
  ipcMain.handle(DESKTOP_IPC_CHANNELS.restartToUpdate, async () => {
    await options.restartToUpdate();
  });
  ipcMain.handle(DESKTOP_IPC_CHANNELS.dismissUpdateNotice, async () => {
    await options.dismissUpdateNotice();
  });
  ipcMain.handle(DESKTOP_IPC_CHANNELS.openUpdateReadme, async () => {
    await options.openUpdateReadme();
  });
  ipcMain.handle(DESKTOP_IPC_CHANNELS.quit, async () => {
    options.quit();
  });

  return () => {
    ipcMain.removeHandler(DESKTOP_IPC_CHANNELS.subscribeState);
    ipcMain.removeHandler(DESKTOP_IPC_CHANNELS.toggleCapture);
    ipcMain.removeHandler(DESKTOP_IPC_CHANNELS.cancelCapture);
    ipcMain.removeHandler(DESKTOP_IPC_CHANNELS.resizeOverlay);
    ipcMain.removeHandler(DESKTOP_IPC_CHANNELS.showSettings);
    ipcMain.removeHandler(DESKTOP_IPC_CHANNELS.hideSettings);
    ipcMain.removeHandler(DESKTOP_IPC_CHANNELS.minimizeSettings);
    ipcMain.removeHandler(DESKTOP_IPC_CHANNELS.toggleSettingsMaximized);
    ipcMain.removeHandler(DESKTOP_IPC_CHANNELS.getSettingsWindowBounds);
    ipcMain.removeHandler(DESKTOP_IPC_CHANNELS.moveSettingsWindow);
    ipcMain.removeHandler(DESKTOP_IPC_CHANNELS.installShortcut);
    ipcMain.removeHandler(DESKTOP_IPC_CHANNELS.installRuleSwitcherShortcut);
    ipcMain.removeHandler(DESKTOP_IPC_CHANNELS.suspendShortcut);
    ipcMain.removeHandler(DESKTOP_IPC_CHANNELS.resumeShortcut);
    ipcMain.removeHandler(DESKTOP_IPC_CHANNELS.openRuleSwitcher);
    ipcMain.removeHandler(DESKTOP_IPC_CHANNELS.closeRuleSwitcher);
    ipcMain.removeHandler(DESKTOP_IPC_CHANNELS.selectRuleSwitcherPreset);
    ipcMain.removeHandler(DESKTOP_IPC_CHANNELS.connectProvider);
    ipcMain.removeHandler(DESKTOP_IPC_CHANNELS.submitProviderAuthorization);
    ipcMain.removeHandler(DESKTOP_IPC_CHANNELS.removeProvider);
    ipcMain.removeHandler(DESKTOP_IPC_CHANNELS.refreshProviders);
    ipcMain.removeHandler(DESKTOP_IPC_CHANNELS.setTranscriptionProvider);
    ipcMain.removeHandler(DESKTOP_IPC_CHANNELS.setInferenceProvider);
    ipcMain.removeHandler(DESKTOP_IPC_CHANNELS.setProviderSetting);
    ipcMain.removeHandler(DESKTOP_IPC_CHANNELS.setAudioInputDevice);
    ipcMain.removeHandler(DESKTOP_IPC_CHANNELS.setAudioOutputDevice);
    ipcMain.removeHandler(DESKTOP_IPC_CHANNELS.setPolishEnabled);
    ipcMain.removeHandler(DESKTOP_IPC_CHANNELS.setActivePolishRulePreset);
    ipcMain.removeHandler(DESKTOP_IPC_CHANNELS.createPolishRulePreset);
    ipcMain.removeHandler(DESKTOP_IPC_CHANNELS.updatePolishRulePreset);
    ipcMain.removeHandler(DESKTOP_IPC_CHANNELS.deletePolishRulePreset);
    ipcMain.removeHandler(DESKTOP_IPC_CHANNELS.duplicatePolishRulePreset);
    ipcMain.removeHandler(DESKTOP_IPC_CHANNELS.reorderPolishRulePresets);
    ipcMain.removeHandler(DESKTOP_IPC_CHANNELS.createDictionaryEntry);
    ipcMain.removeHandler(DESKTOP_IPC_CHANNELS.updateDictionaryEntry);
    ipcMain.removeHandler(DESKTOP_IPC_CHANNELS.deleteDictionaryEntry);
    ipcMain.removeHandler(DESKTOP_IPC_CHANNELS.performPermissionAction);
    ipcMain.removeHandler(DESKTOP_IPC_CHANNELS.refreshPermissions);
    ipcMain.removeHandler(DESKTOP_IPC_CHANNELS.listHistory);
    ipcMain.removeHandler(DESKTOP_IPC_CHANNELS.rerunSession);
    ipcMain.removeHandler(DESKTOP_IPC_CHANNELS.deleteSession);
    ipcMain.removeHandler(DESKTOP_IPC_CHANNELS.checkForUpdates);
    ipcMain.removeHandler(DESKTOP_IPC_CHANNELS.downloadUpdate);
    ipcMain.removeHandler(DESKTOP_IPC_CHANNELS.restartToUpdate);
    ipcMain.removeHandler(DESKTOP_IPC_CHANNELS.dismissUpdateNotice);
    ipcMain.removeHandler(DESKTOP_IPC_CHANNELS.openUpdateReadme);
    ipcMain.removeHandler(DESKTOP_IPC_CHANNELS.quit);
  };
}
