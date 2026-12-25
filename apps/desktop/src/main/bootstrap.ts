import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { app, shell } from 'electron';
import type { autoUpdater as electronAutoUpdater } from 'electron-updater';

import type {
  DictationSessionRecord,
  DictationSessionStatus,
  HistoryPageRequest,
  HistoryPageResponse,
} from '@toph/desktop-contracts';
import {
  createDefaultAppSettings,
  createPolishService,
  createSessionOutputService,
  createSessionPolishCoordinator,
  createSessionTranscriptionCoordinator,
  defaultPolishRulePresets,
  ensureDictionaryEnabledLimit,
  normalizeDictionaryEntryDraft,
  normalizeRulePresetDraft,
  type DictionaryEntry,
  type PolishRulePreset,
} from '@toph/dictation-core';

import macAppIconPath from '../../../../assets/app-icons/icon-mac.png?asset';
import appIconPath from '../../../../assets/app-icons/icon.png?asset';
import { createTranscriptionDiagnostics } from './diagnostics/transcription-diagnostics';
import { createDictationController } from './dictation';
import { buildSessionErrorReport, sanitizeErrorMessage } from './history/error-report';
import { registerDesktopIpc } from './ipc';
import { createElectronCaptureAudioRecorder } from './managers/audio-recorder';
import { createClipboardManager } from './managers/clipboard';
import { createPermissionManager } from './managers/permissions';
import { createShortcutManager } from './managers/shortcuts';
import { createWindowManager } from './managers/windows';
import { resolveTophDataPaths } from './paths';
import { repairLegacyLinuxLauncher } from './platform/linux/launcher-entry';
import { createPricingService } from './pricing/pricing-service';
import { openAiSubProviderDefinition } from './providers/openai-sub/definition';
import { openAiProviderDefinition } from './providers/openai/definition';
import { createProviderRegistry } from './providers/provider-registry';
import { createProviderService } from './providers/provider-service';
import { createSessionSegmentationService } from './segmentation/session-segmentation-service';
import { createDefaultStreamingVadRuntime } from './segmentation/streaming-vad-runtime';
import { createAppSettingsStore } from './settings/app-settings-store';
import { seedDefaultDictionaryEntriesIfNeeded } from './settings/default-dictionary-entries';
import { createDesktopStateStore } from './state';
import { createRecordingSessionStore } from './stores/session-store';
import { createDesktopTrayController } from './tray';
import { createDesktopUpdateCoordinator } from './updater/update-coordinator';

const mainBundleDir = dirname(fileURLToPath(import.meta.url));
const electronRequire = createRequire(import.meta.url);
const { autoUpdater } = electronRequire('electron-updater') as {
  autoUpdater: typeof electronAutoUpdater;
};
const appName = 'Toph';

const defaultAppSettings = createDefaultAppSettings(process.platform);

function describeUnexpectedError(prefix: string, error: unknown) {
  const detail = error instanceof Error ? error.message : 'Unknown error';
  return `${prefix} ${detail}.`;
}

function toPolishState(rulePresets: PolishRulePreset[], dictionary: DictionaryEntry[]) {
  return {
    rulePresets: rulePresets.map((rulePreset) => ({
      id: rulePreset.id,
      title: rulePreset.title,
      description: rulePreset.description,
      body: rulePreset.body,
      bodyHash: rulePreset.bodyHash,
      sortOrder: rulePreset.sortOrder,
    })),
    dictionary: dictionary.map((entry) => ({
      id: entry.id,
      term: entry.term,
      hint: entry.hint,
      enabled: entry.enabled,
      createdAt: entry.createdAt,
      updatedAt: entry.updatedAt,
    })),
  };
}

export async function bootstrap(options: {
  shouldToggleOnLaunch: boolean;
  shouldOpenRuleSwitcherOnLaunch: boolean;
  toggleCaptureFlag: string;
  ruleSwitcherFlag: string;
}) {
  app.setName(appName);

  const singleInstance = app.requestSingleInstanceLock();
  if (!singleInstance) {
    app.quit();
    return;
  }

  let isQuitting = false;
  let pendingToggle = options.shouldToggleOnLaunch;
  let pendingRuleSwitcher = options.shouldOpenRuleSwitcherOnLaunch;

  const stateStore = createDesktopStateStore({ appVersion: app.getVersion() });
  const runtimeAppIconPath = process.platform === 'darwin' ? macAppIconPath : appIconPath;
  const windows = createWindowManager({
    appName,
    appIconPath: runtimeAppIconPath,
    isQuitting: () => isQuitting,
  });
  const permissions = createPermissionManager();
  const clipboard = createClipboardManager();

  await app.whenReady();

  if (process.platform === 'darwin' && !app.isPackaged) {
    app.dock?.setIcon(macAppIconPath);
  }
  if (process.platform === 'linux') {
    // Installs from before the install script have a launcher entry without an icon
    // or window class, and the updater never replaces it. Runs in the background
    // because a failure only leaves the launcher as it was.
    void repairLegacyLinuxLauncher({ env: process.env, homeDirectory: homedir() }).then(
      (result) => {
        if (result.status === 'repaired') {
          console.info(`Upgraded the Toph launcher entry at ${result.desktopEntryPath}`);
        }
      },
      (error: unknown) => {
        console.warn(describeUnexpectedError('Could not upgrade the Toph launcher entry:', error));
      },
    );
  }

  const updates = createDesktopUpdateCoordinator({
    stateStore,
    updater: autoUpdater,
    openExternal: shell.openExternal,
    canRestartToUpdate: () => stateStore.getState().phase === 'idle',
    prepareToRestart: () => {
      isQuitting = true;
      app.releaseSingleInstanceLock();
    },
  });

  const dataPaths = await resolveTophDataPaths();
  const sessionStore = await createRecordingSessionStore({
    paths: dataPaths,
    migrationsFolder: join(mainBundleDir, '../../drizzle'),
  });
  try {
    await sessionStore.pruneRetainedSessions();
  } catch (error) {
    console.error('Toph could not prune retained session audio on startup.', error);
  }
  for (const [index, rulePreset] of defaultPolishRulePresets.entries()) {
    await sessionStore.syncDefaultPolishRulePreset({ ...rulePreset, sortOrder: index });
  }
  const legacyPolishSettings = await sessionStore.getLegacyPolishSettings();
  // The registry is built first: it owns what each provider declares, and the settings normaliser
  // needs those declarations to materialise provider settings and to validate routing.
  const providerRegistry = createProviderRegistry([
    openAiSubProviderDefinition,
    openAiProviderDefinition,
  ]);
  const settingsStore = await createAppSettingsStore({
    settingsPath: dataPaths.settingsPath,
    providerDeclarations: Object.fromEntries(
      providerRegistry
        .list()
        .map((definition) => [
          definition.id,
          { roles: definition.roles, settingsFields: definition.settingsFields },
        ]),
    ),
    listRulePresetIds: async () =>
      (await sessionStore.listPolishRulePresets()).map((rulePreset) => rulePreset.id),
    defaultSettings: legacyPolishSettings
      ? {
          ...defaultAppSettings,
          polish: {
            ...defaultAppSettings.polish,
            enabled: legacyPolishSettings.enabled,
            rulePresetId: legacyPolishSettings.activeRulePresetId,
          },
        }
      : defaultAppSettings,
  });
  await seedDefaultDictionaryEntriesIfNeeded({ settingsStore, sessionStore });
  const pricing = await createPricingService({ modelsDevCachePath: dataPaths.modelsDevCachePath });
  const refreshDashboardStats = async () => {
    stateStore.setDashboardStats(
      await sessionStore.getDashboardStats({
        now: Date.now(),
        rollingWindowDays: 28,
        typingWpm: settingsStore.getSettings().dashboard.typingWpm,
      }),
    );
  };
  const refreshPolishState = async () => {
    stateStore.setPolish(
      toPolishState(
        await sessionStore.listPolishRulePresets(),
        await sessionStore.listDictionaryEntries(),
      ),
    );
  };
  let writingDataQueue: Promise<unknown> = Promise.resolve();
  const updateWritingData = async (operation: () => Promise<void>) => {
    const task = writingDataQueue.then(async () => {
      if (stateStore.getState().phase !== 'idle') {
        throw new Error('Settings cannot be changed while dictation is active.');
      }
      await operation();
      await refreshPolishState();
    });
    writingDataQueue = task.catch(() => {});
    return task;
  };
  const publishSettings = async () => {
    stateStore.setSettings(settingsStore.getSettings());
    await refreshDashboardStats();
    await refreshPolishState();
  };
  const unsubscribeSettings = settingsStore.subscribe(() => {
    void publishSettings();
  });
  stateStore.setSettings(settingsStore.getSettings());
  if (!settingsStore.getSettings().polish.rulePresetId) {
    const firstRulePreset = (await sessionStore.listPolishRulePresets())[0];
    if (firstRulePreset) {
      await settingsStore.setPolishRulePreset(firstRulePreset.id);
      stateStore.setSettings(settingsStore.getSettings());
    }
  }
  await refreshPolishState();
  await refreshDashboardStats();
  const sensitiveErrorReportRoots = [dataPaths.dataDirectory, process.env.HOME ?? ''];
  const transcriptionDiagnostics = createTranscriptionDiagnostics({
    filePath: dataPaths.transcriptionDiagnosticsPath,
    sensitiveRoots: sensitiveErrorReportRoots,
  });
  const toDictationSessionRecord = (
    record: Awaited<ReturnType<typeof sessionStore.listHistoryPage>>['items'][number],
  ): DictationSessionRecord => ({
    id: record.session.id,
    status: record.session.status as DictationSessionStatus,
    createdAt: record.session.createdAt,
    errorMessage: record.session.errorMessage
      ? sanitizeErrorMessage(record.session.errorMessage, sensitiveErrorReportRoots)
      : null,
    errorReport: buildSessionErrorReport(record, sensitiveErrorReportRoots),
    audioPrunedAt: record.session.audioPrunedAt,
    canRetry: record.rawAudioAvailable,
    selectedOutput: record.selectedOutput
      ? {
          id: record.selectedOutput.id,
          text: record.selectedOutput.text,
          kind: record.selectedOutput.kind,
          rulePresetId: record.selectedOutput.rulePresetId,
          rulePresetHash: record.selectedOutput.rulePresetHash,
          createdAt: record.selectedOutput.createdAt,
        }
      : null,
    pasteStatus: 'idle',
    pasteDetail: 'Loaded from local history.',
  });
  const listHistory = async (request?: HistoryPageRequest): Promise<HistoryPageResponse> => {
    const page = await sessionStore.listHistoryPage(request);
    return {
      items: page.items.map(toDictationSessionRecord),
      nextCursor: page.nextCursor,
      totalCount: page.totalCount,
    };
  };
  const notifyHistoryChanged = async () => {
    stateStore.bumpHistoryRevision();
  };
  await notifyHistoryChanged();
  const audioRecorder = createElectronCaptureAudioRecorder();
  const vadRuntime = createDefaultStreamingVadRuntime({
    onStatusChanged: stateStore.setVadRuntimeStatus,
  });
  await vadRuntime.prepare();
  stateStore.setVadRuntimeStatus(vadRuntime.getStatus());
  const segmentation = createSessionSegmentationService({ sessionStore, vadRuntime });
  const outputs = createSessionOutputService({ sessionStore });
  const providers = createProviderService({
    registry: providerRegistry,
    credentialsPath: dataPaths.authPath,
    settingsStore,
    pricing,
    openExternal: shell.openExternal,
    onStateChanged: stateStore.setProviders,
  });
  stateStore.setProviders(await providers.getState());
  const polish = createPolishService({
    settingsStore,
    sessionStore,
    outputs,
    resolveInferenceClient: providers.resolveInferenceClient,
  });
  const sessionPolish = createSessionPolishCoordinator({
    settingsStore,
    sessionStore,
    outputs,
    polish,
  });
  const transcription = createSessionTranscriptionCoordinator({
    sessionStore,
    resolveTranscriptionClient: providers.resolveTranscriptionClient,
    readBatchAudio: (derivedAudioPath) => readFile(derivedAudioPath),
    diagnostics: transcriptionDiagnostics,
    // Wired here rather than inside either coordinator, so transcription keeps no dependency on
    // polishing. The hook swallows failures, so polishing can never fail a transcription task.
    onBatchTranscribed: (batch) => sessionPolish.onBatchTranscribed(batch),
  });

  const refreshPasteSupport = async () => {
    try {
      stateStore.setPasteSupport(await clipboard.describePasteSupport());
    } catch (error) {
      stateStore.setPasteSupport({
        helper: null,
        detail: describeUnexpectedError(
          'Desktop paste capabilities could not be inspected.',
          error,
        ),
      });
    }
  };
  const ensurePermissionsReady = async () => {
    const permissionState = await permissions.inspectRequiredPermissions();
    stateStore.setPermissions(permissionState);
    if (!permissionState.ready) {
      windows.showSettings();
    }
    return permissionState.ready;
  };
  const refreshReadiness = async () => {
    await Promise.all([ensurePermissionsReady(), refreshPasteSupport()]);
  };
  const ensureProvidersReady = async () => {
    const providerState = await providers.getState();
    stateStore.setProviders(providerState);
    if (!providerState.ready) {
      windows.showSettings();
    }
    return providerState.ready;
  };
  const ensureWritingReady = async () => {
    // Setup intentionally requires a chosen writing style even if polish is later disabled;
    // this avoids silent defaults and keeps Settings ready when the user re-enables polish.
    const rulePresetId = settingsStore.getSettings().polish.rulePresetId;
    const ready = !!rulePresetId && !!(await sessionStore.getPolishRulePreset(rulePresetId));
    if (!ready) {
      windows.showSettings();
    }
    return ready;
  };
  const dictation = createDictationController({
    stateStore,
    sessionStore,
    segmentation,
    transcription,
    sessionPolish,
    outputs,
    polish,
    settingsStore,
    providers,
    audioRecorder,
    clipboard,
    ensurePermissionsReady: async () =>
      (await ensureProvidersReady()) &&
      (await ensurePermissionsReady()) &&
      (await ensureWritingReady()),
    windows,
    onPasteSupportMayHaveChanged: refreshPasteSupport,
    onDashboardStatsChanged: refreshDashboardStats,
    onRecentSessionsChanged: notifyHistoryChanged,
    diagnostics: transcriptionDiagnostics,
  });
  let ruleSwitcherTimer: ReturnType<typeof setTimeout> | null = null;
  let ruleSwitcherSelectionGeneration = 0;
  const ruleSwitcherPendingSelectionMs = 450;
  const ruleSwitcherAcknowledgementMs = 1_100;
  const invalidateRuleSwitcherSelection = () => {
    ruleSwitcherSelectionGeneration += 1;
  };
  const clearRuleSwitcherTimer = () => {
    if (!ruleSwitcherTimer) {
      return;
    }
    clearTimeout(ruleSwitcherTimer);
    ruleSwitcherTimer = null;
  };
  const closeRuleSwitcherAfter = (delayMs: number) => {
    clearRuleSwitcherTimer();
    ruleSwitcherTimer = setTimeout(() => {
      ruleSwitcherTimer = null;
      invalidateRuleSwitcherSelection();
      stateStore.closeRuleSwitcher();
    }, delayMs);
  };
  const openRuleSwitcher = async () => {
    const state = stateStore.getState();
    if (state.phase !== 'idle' || state.ruleSwitcher.mode !== 'idle') {
      return;
    }

    invalidateRuleSwitcherSelection();
    windows.showOverlay();
    if (!settingsStore.getSettings().polish.enabled) {
      stateStore.showRuleSwitcherDisabled();
      closeRuleSwitcherAfter(3_000);
      return;
    }

    stateStore.openRuleSwitcher();
    closeRuleSwitcherAfter(8_000);
  };
  const closeRuleSwitcher = async () => {
    invalidateRuleSwitcherSelection();
    clearRuleSwitcherTimer();
    stateStore.closeRuleSwitcher();
  };
  const handleDictationTrigger = async () => {
    if (stateStore.getState().ruleSwitcher.mode !== 'idle') {
      await closeRuleSwitcher();
      return;
    }

    await dictation.toggleCapture();
  };
  const selectRuleSwitcherPreset = async (rulePresetId: string) => {
    if (stateStore.getState().ruleSwitcher.mode !== 'selecting') {
      return;
    }
    const selectionGeneration = ruleSwitcherSelectionGeneration + 1;
    ruleSwitcherSelectionGeneration = selectionGeneration;
    const selectionIsCurrent = () =>
      ruleSwitcherSelectionGeneration === selectionGeneration &&
      stateStore.getState().ruleSwitcher.mode === 'selecting';

    try {
      const rulePreset = await sessionStore.getPolishRulePreset(rulePresetId);
      if (!selectionIsCurrent()) {
        return;
      }

      if (!rulePreset) {
        throw new Error(`Polish rule preset "${rulePresetId}" is not available.`);
      }

      await settingsStore.setPolishRulePreset(rulePresetId);
      if (!selectionIsCurrent()) {
        return;
      }

      clearRuleSwitcherTimer();
      ruleSwitcherTimer = setTimeout(() => {
        ruleSwitcherTimer = null;
        if (!selectionIsCurrent()) {
          return;
        }

        stateStore.showRuleSwitcherSelected(rulePresetId, `${rulePreset.title} selected`);
        closeRuleSwitcherAfter(ruleSwitcherAcknowledgementMs);
      }, ruleSwitcherPendingSelectionMs);
    } catch (error) {
      if (!selectionIsCurrent()) {
        return;
      }

      await closeRuleSwitcher();
      throw error;
    }
  };
  const shortcuts = createShortcutManager({
    stateStore,
    config: {
      launcherScriptPath: join(mainBundleDir, '../../../../scripts/toph-desktop.sh'),
      triggerScriptPath: dataPaths.shortcutTriggerScriptPath,
      toggleCaptureFlag: options.toggleCaptureFlag,
      ruleSwitcherFlag: options.ruleSwitcherFlag,
    },
    onDictationTrigger: () => {
      void handleDictationTrigger();
    },
    onRuleSwitcherTrigger: () => {
      void openRuleSwitcher();
    },
    persistDictationShortcut: async (chord) => {
      await settingsStore.setShortcut(chord);
    },
    persistRuleSwitcherShortcut: async (chord) => {
      await settingsStore.setRuleSwitcherShortcut(chord);
    },
  });
  const tray = createDesktopTrayController({
    appName,
    getState: stateStore.getState,
    showSettings: windows.showSettings,
    quit: () => {
      isQuitting = true;
      app.quit();
    },
  });

  app.on('second-instance', (_event, argv) => {
    if (isQuitting) {
      return;
    }

    if (argv.includes(options.toggleCaptureFlag)) {
      if (!app.isReady()) {
        pendingToggle = true;
        return;
      }

      void handleDictationTrigger();
      return;
    }

    if (argv.includes(options.ruleSwitcherFlag)) {
      if (!app.isReady()) {
        pendingRuleSwitcher = true;
        return;
      }

      void openRuleSwitcher();
      return;
    }

    if (!app.isReady()) {
      return;
    }

    windows.showSettings();
  });

  app.on('before-quit', () => {
    isQuitting = true;
  });

  const unsubscribeState = stateStore.subscribe((state) => {
    windows.sendState(state);
    tray.refresh();
  });
  const unregisterIpc = registerDesktopIpc({
    providerRegistry,
    getState: stateStore.getState,
    toggleCapture: handleDictationTrigger,
    cancelCapture: dictation.cancelCapture,
    resizeOverlay: windows.resizeOverlay,
    showSettings: windows.showSettings,
    hideSettings: windows.hideSettings,
    minimizeSettings: windows.minimizeSettings,
    toggleSettingsMaximized: windows.toggleSettingsMaximized,
    getSettingsBounds: windows.getSettingsBounds,
    moveSettings: windows.moveSettings,
    installShortcut: shortcuts.installDictationShortcut,
    installRuleSwitcherShortcut: shortcuts.installRuleSwitcherShortcut,
    suspendShortcut: shortcuts.suspend,
    resumeShortcut: shortcuts.resume,
    openRuleSwitcher,
    closeRuleSwitcher,
    selectRuleSwitcherPreset,
    connectProvider: async (providerId, input) => {
      stateStore.setProviders(await providers.getState());
      try {
        stateStore.setProviders(await providers.connectProvider(providerId, input));
      } finally {
        stateStore.setProviders(await providers.getState());
      }
    },
    submitProviderAuthorization: async (providerId, input) => {
      try {
        stateStore.setProviders(await providers.submitProviderAuthorization(providerId, input));
      } finally {
        stateStore.setProviders(await providers.getState());
      }
    },
    removeProvider: async (providerId) => {
      stateStore.setProviders(await providers.removeProvider(providerId));
    },
    refreshProviders: async () => {
      stateStore.setProviders(await providers.refreshProviders());
    },
    setTranscriptionProvider: async (providerId) => {
      if (stateStore.getState().phase !== 'idle')
        throw new Error('Settings cannot be changed while dictation is active.');
      await settingsStore.setTranscriptionProvider(providerId);
    },
    setInferenceProvider: async (providerId) => {
      if (stateStore.getState().phase !== 'idle')
        throw new Error('Settings cannot be changed while dictation is active.');
      await settingsStore.setInferenceProvider(providerId);
    },
    setProviderSetting: async (providerId, group, key, value) => {
      if (stateStore.getState().phase !== 'idle')
        throw new Error('Settings cannot be changed while dictation is active.');
      await settingsStore.setProviderSetting(providerId, group, key, value);
    },
    setAudioInputDevice: async (device) => {
      if (stateStore.getState().phase !== 'idle')
        throw new Error('Settings cannot be changed while dictation is active.');
      await settingsStore.setAudioInputDevice(device);
    },
    setAudioOutputDevice: async (device) => {
      if (stateStore.getState().phase !== 'idle')
        throw new Error('Settings cannot be changed while dictation is active.');
      await settingsStore.setAudioOutputDevice(device);
    },
    setPolishEnabled: async (enabled) => {
      if (stateStore.getState().phase !== 'idle')
        throw new Error('Settings cannot be changed while dictation is active.');
      await settingsStore.setPolishEnabled(enabled);
    },
    setTypingWpm: async (typingWpm) => {
      if (stateStore.getState().phase !== 'idle')
        throw new Error('Settings cannot be changed while dictation is active.');
      await settingsStore.setTypingWpm(typingWpm);
    },
    setActivePolishRulePreset: async (rulePresetId) => {
      if (stateStore.getState().phase !== 'idle')
        throw new Error('Settings cannot be changed while dictation is active.');
      await updateWritingData(async () => {
        if (!(await sessionStore.getPolishRulePreset(rulePresetId))) {
          throw new Error(`Polish rule preset "${rulePresetId}" is not available.`);
        }
        await settingsStore.setPolishRulePreset(rulePresetId);
      });
    },
    createPolishRulePreset: async (draft) => {
      if (stateStore.getState().phase !== 'idle')
        throw new Error('Settings cannot be changed while dictation is active.');
      await updateWritingData(async () => {
        await sessionStore.createPolishRulePreset(normalizeRulePresetDraft(draft));
      });
    },
    updatePolishRulePreset: async (id, draft) => {
      if (stateStore.getState().phase !== 'idle')
        throw new Error('Settings cannot be changed while dictation is active.');
      await updateWritingData(async () => {
        await sessionStore.updatePolishRulePreset(id, normalizeRulePresetDraft(draft));
      });
    },
    deletePolishRulePreset: async (id) => {
      if (stateStore.getState().phase !== 'idle')
        throw new Error('Settings cannot be changed while dictation is active.');
      await updateWritingData(async () => {
        if (settingsStore.getSettings().polish.rulePresetId === id) {
          throw new Error('Choose another active rule preset before deleting this one.');
        }
        await sessionStore.deletePolishRulePreset(id);
      });
    },
    duplicatePolishRulePreset: async (id) => {
      if (stateStore.getState().phase !== 'idle')
        throw new Error('Settings cannot be changed while dictation is active.');
      await updateWritingData(async () => {
        await sessionStore.duplicatePolishRulePreset(id);
      });
    },
    reorderPolishRulePresets: async (ids) => {
      if (stateStore.getState().phase !== 'idle')
        throw new Error('Settings cannot be changed while dictation is active.');
      await updateWritingData(async () => {
        await sessionStore.reorderPolishRulePresets(ids);
      });
    },
    createDictionaryEntry: async (draft) => {
      if (stateStore.getState().phase !== 'idle')
        throw new Error('Settings cannot be changed while dictation is active.');
      await updateWritingData(async () => {
        const normalized = normalizeDictionaryEntryDraft(draft);
        ensureDictionaryEnabledLimit({
          entries: await sessionStore.listDictionaryEntries(),
          draft: normalized,
        });
        await sessionStore.createDictionaryEntry(normalized);
      });
    },
    updateDictionaryEntry: async (id, draft) => {
      if (stateStore.getState().phase !== 'idle')
        throw new Error('Settings cannot be changed while dictation is active.');
      await updateWritingData(async () => {
        const normalized = normalizeDictionaryEntryDraft(draft);
        ensureDictionaryEnabledLimit({
          entries: await sessionStore.listDictionaryEntries(),
          draft: normalized,
          existingId: id,
        });
        await sessionStore.updateDictionaryEntry(id, normalized);
      });
    },
    deleteDictionaryEntry: async (id) => {
      if (stateStore.getState().phase !== 'idle')
        throw new Error('Settings cannot be changed while dictation is active.');
      await updateWritingData(async () => {
        await sessionStore.deleteDictionaryEntry(id);
      });
    },
    performPermissionAction: async (permissionId) => {
      stateStore.setPermissions(await permissions.performPermissionAction(permissionId));
      await refreshPasteSupport();
    },
    refreshPermissions: async () => {
      await refreshReadiness();
    },
    listHistory,
    rerunSession: async (sessionId) => {
      try {
        await dictation.rerunSession(sessionId);
      } finally {
        await refreshDashboardStats();
        await notifyHistoryChanged();
      }
    },
    deleteSession: async (sessionId) => {
      if (stateStore.getState().phase !== 'idle') {
        throw new Error('History cannot be changed while dictation is active.');
      }

      await sessionStore.removeSession(sessionId);
      await refreshDashboardStats();
      await notifyHistoryChanged();
    },
    checkForUpdates: updates.checkForUpdates,
    downloadUpdate: updates.downloadUpdate,
    restartToUpdate: updates.restartToUpdate,
    dismissUpdateNotice: async () => {
      updates.dismissUpdateNotice();
    },
    openUpdateReadme: updates.openUpdateReadme,
    quit: () => {
      isQuitting = true;
      app.quit();
    },
  });

  await windows.create();
  await ensureProvidersReady();
  await ensurePermissionsReady();
  await ensureWritingReady();
  const stopTrackingOverlayPlacement = windows.trackOverlayPlacement();
  tray.create();
  let quitCleanupStarted = false;
  let quitCleanupComplete = false;

  await shortcuts.registerSavedShortcuts({
    dictation: settingsStore.getSettings().shortcut.chord,
    ruleSwitcher: settingsStore.getSettings().ruleSwitcherShortcut.chord,
  });
  if (
    !stateStore.getState().shortcut.registered ||
    !stateStore.getState().ruleSwitcherShortcut.registered
  ) {
    windows.showSettings();
  }

  await refreshPasteSupport();

  if (pendingToggle) {
    pendingToggle = false;
    void handleDictationTrigger();
  }
  if (pendingRuleSwitcher) {
    pendingRuleSwitcher = false;
    void openRuleSwitcher();
  }

  app.on('activate', windows.showSettings);
  app.on('will-quit', (event) => {
    if (quitCleanupComplete) {
      return;
    }

    event.preventDefault();
    if (quitCleanupStarted) {
      return;
    }

    quitCleanupStarted = true;
    tray.dispose();
    stopTrackingOverlayPlacement();
    unregisterIpc();
    unsubscribeState();
    unsubscribeSettings();
    clearRuleSwitcherTimer();
    updates.dispose();
    shortcuts.unregister();

    void (async () => {
      const cleanupTasks: Array<[string, () => Promise<void> | void]> = [
        ['dictation', () => dictation.dispose()],
        ['transcription', () => transcription.dispose()],
        // After transcription, so the events its disposal emits are on disk before the process
        // exits. Failures here are isolated by the loop below, as for every other task.
        ['transcription diagnostics', () => transcriptionDiagnostics.flush()],
        ['session polish', () => sessionPolish.dispose()],
        ['VAD runtime', () => vadRuntime.dispose()],
        ['providers', () => providers.dispose()],
        ['session store', () => sessionStore.close()],
      ];

      for (const [name, cleanup] of cleanupTasks) {
        try {
          await cleanup();
        } catch (error) {
          console.error(`Toph quit cleanup failed for ${name}.`, error);
        }
      }

      quitCleanupComplete = true;
      app.exit(0);
    })();
  });
}
