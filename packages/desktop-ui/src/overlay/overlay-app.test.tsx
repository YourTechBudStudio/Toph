import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, vi } from 'vitest';

import type { AppState, DesktopApi } from '@toph/desktop-contracts';

import { playSoundEvent } from '../hooks/use-audio-devices';
import { createStaticDesktopApiStub } from '../test-support/desktop-api-stub';
import { OverlayApp } from './overlay-app';

vi.mock('../hooks/use-audio-devices', () => ({
  playSoundEvent: vi.fn<typeof playSoundEvent>(),
}));

const baseState: AppState = {
  app: {
    version: '0.0.2',
    update: { kind: 'idle', lastCheckedAt: null },
  },
  phase: 'transcribing',
  activeFailure: null,
  activeInputDeviceFallback: null,
  shortcut: {
    chord: { modifiers: ['control', 'alt'], key: 'Space' },
    accelerator: 'Control+Alt+Space',
    label: 'Ctrl+Alt+Space',
    registered: true,
    backend: 'electron-global-shortcut',
    detail: 'Electron global shortcut registration is active.',
    installable: true,
    installed: true,
  },
  ruleSwitcherShortcut: {
    chord: { modifiers: ['control'], key: 'Space' },
    accelerator: 'Control+Space',
    label: 'Ctrl+Space',
    registered: true,
    backend: 'electron-global-shortcut',
    detail: 'Electron global shortcut registration is active.',
    installable: true,
    installed: true,
  },
  ruleSwitcher: {
    mode: 'idle',
    selectedRulePresetId: null,
    message: null,
  },
  environment: {
    platform: 'linux',
    sessionType: 'wayland',
    currentDesktop: 'GNOME',
  },
  providers: {
    ready: true,
    providers: [
      {
        id: 'openai-sub',
        label: 'OpenAI (ChatGPT Plus/Pro subscription)',
        description: 'Use your ChatGPT subscription to transcribe recordings.',
        billingMode: 'subscription',
        roles: ['transcription', 'inference'],
        auth: { kind: 'oauth' },
        settingsFields: { provider: [], transcription: [], inference: [] },
        connectionSummary: {},
        status: 'connected',
        accountId: 'account-id',
        expires: Date.now() + 3_600_000,
        error: null,
      },
    ],
  },
  vad: {
    kind: 'ready',
    activeAnalyzer: 'silero',
    detail: 'Voice activity detection is ready.',
  },
  settings: {
    version: 1,
    shortcut: { chord: { modifiers: ['control', 'alt'], key: 'Space' } },
    ruleSwitcherShortcut: { chord: { modifiers: ['control'], key: 'Space' } },
    transcription: { providerId: 'openai-sub' },
    inference: { providerId: 'openai-sub' },
    providers: {
      'openai-sub': {
        provider: {},
        transcription: { model: 'chatgpt-backend-transcribe' },
        inference: { model: 'gpt-5.4-mini', reasoningEffort: 'medium' },
      },
      openai: {
        provider: {},
        transcription: { model: 'gpt-4o-transcribe' },
        inference: { model: 'gpt-5.4-mini', api: 'chat', reasoningEffort: '' },
      },
    },
    audio: {
      inputDevice: { id: 'default', label: null },
      outputDevice: { id: 'default', label: null },
    },
    polish: { enabled: true, rulePresetId: 'general', dictionaryDefaultsSeeded: false },
    dashboard: { typingWpm: 50 },
  },
  polish: {
    rulePresets: [
      {
        id: 'general',
        title: 'General',
        description: 'Clean rules',
        body: 'General rules',
        bodyHash: 'hash',
        sortOrder: 0,
      },
    ],
    dictionary: [],
  },
  permissions: {
    ready: true,
    requirements: [],
  },
  pasteSupport: {
    helper: 'ydotool',
    detail: 'Clipboard-first mode is active. Auto-paste will be attempted with ydotool.',
  },
  lastPasteAttempt: {
    helper: 'ydotool',
    status: 'success',
    detail: 'Transcript copied to the clipboard and paste was attempted with ydotool.',
  },
  lastTranscript: 'hello',
  historyRevision: 0,
  dashboardStats: {
    rollingWindowDays: 28,
    words: 0,
    averageSpokenWpm: null,
    timeSavedMinutes: 0,
    meteredSpendUsdMicros: 0,
    subscriptionEstimatedCostUsdMicros: 0,
    totalEstimatedCostUsdMicros: 0,
    costEstimateIncomplete: false,
  },
  updatedAt: 1,
};

class TestResizeObserver {
  observe() {}
  disconnect() {}
}

beforeAll(() => {
  Object.defineProperty(globalThis, 'ResizeObserver', {
    value: TestResizeObserver,
    configurable: true,
  });
});

afterEach(() => {
  vi.restoreAllMocks();
});

function createClient(state: AppState, overrides: Partial<DesktopApi> = {}): DesktopApi {
  return createStaticDesktopApiStub(state, overrides);
}

function mockContentSize(size: { width: number; height: number }) {
  vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(size.width);
  vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(size.height);
}

function readPillSize(overlay: HTMLElement) {
  const { width, height } = overlay.querySelector('section')!.style;
  return { width, height };
}

/** A client whose state the test changes over time, as the main process does. */
function createLiveClient(initial: AppState, overrides: Partial<DesktopApi> = {}) {
  let publish: (state: AppState) => void = () => {};
  const client = createClient(initial, {
    subscribeState: (listener) => {
      publish = listener;
      listener(initial);
      return () => {};
    },
    ...overrides,
  });
  return {
    client,
    publish: async (state: AppState) => {
      await act(async () => {
        publish(state);
      });
    },
  };
}

describe('OverlayApp', () => {
  it('renders the idle ready indicator', async () => {
    render(
      <OverlayApp client={createClient({ ...baseState, phase: 'idle' })} soundsEnabled={false} />,
    );

    expect(await screen.findByLabelText('Toph ready')).toBeTruthy();
  });

  it('renders the transcribing state without Electron globals', async () => {
    render(<OverlayApp client={createClient(baseState)} soundsEnabled={false} />);

    expect(await screen.findByRole('heading', { name: 'Transcribing...' })).toBeTruthy();
  });

  it('renders the polishing state', async () => {
    render(
      <OverlayApp
        client={createClient({ ...baseState, phase: 'polishing' })}
        soundsEnabled={false}
      />,
    );

    expect(await screen.findByRole('heading', { name: 'Polishing...' })).toBeTruthy();
  });

  it('renders the input fallback notice while listening', async () => {
    render(
      <OverlayApp
        client={createClient({
          ...baseState,
          phase: 'listening',
          activeInputDeviceFallback: {
            selectedLabel: 'Shure MV7',
            defaultLabel: 'MacBook Pro Microphone',
          },
        })}
        soundsEnabled={false}
      />,
    );

    await screen.findByRole('heading', { name: 'Listening...' });
    expect(screen.getByText('Using default input')).toBeTruthy();
    expect(screen.getByText('MacBook Pro Microphone')).toBeTruthy();
  });

  it('cancels active dictation from the overlay button', async () => {
    const cancelCapture = vi.fn<() => Promise<void>>(async () => {});
    render(
      <OverlayApp client={createClient(baseState, { cancelCapture })} soundsEnabled={false} />,
    );

    fireEvent.click(await screen.findByRole('button', { name: 'Cancel dictation' }));

    expect(cancelCapture).toHaveBeenCalledOnce();
  });

  it('cancels active dictation with Escape when the overlay is focused', async () => {
    const cancelCapture = vi.fn<() => Promise<void>>(async () => {});
    render(
      <OverlayApp client={createClient(baseState, { cancelCapture })} soundsEnabled={false} />,
    );

    await screen.findByRole('heading', { name: 'Transcribing...' });
    fireEvent.keyDown(window, { key: 'Escape' });

    expect(cancelCapture).toHaveBeenCalledOnce();
  });

  it('retries a retryable failed session from the overlay', async () => {
    const rerunSession = vi.fn<DesktopApi['rerunSession']>(async () => {});
    render(
      <OverlayApp
        client={createClient(
          {
            ...baseState,
            phase: 'failed',
            activeFailure: { sessionId: 'session-failed', canRetry: true },
          },
          { rerunSession },
        )}
        soundsEnabled={false}
      />,
    );

    await screen.findByRole('heading', { name: 'Failed' });
    const retryButton = await screen.findByRole('button', { name: 'Retry this session' });
    await act(async () => {
      fireEvent.click(retryButton);
    });

    expect(rerunSession).toHaveBeenCalledWith('session-failed');
  });

  it('renders the copied fallback state', async () => {
    render(
      <OverlayApp client={createClient({ ...baseState, phase: 'copied' })} soundsEnabled={false} />,
    );

    expect(await screen.findByRole('heading', { name: 'Transcription copied' })).toBeTruthy();
  });

  it('renders and dismisses the cancelled state', async () => {
    const cancelCapture = vi.fn<() => Promise<void>>(async () => {});
    render(
      <OverlayApp
        client={createClient({ ...baseState, phase: 'cancelled' }, { cancelCapture })}
        soundsEnabled={false}
      />,
    );

    await screen.findByRole('heading', { name: 'Cancelled' });
    fireEvent.click(await screen.findByRole('button', { name: 'Dismiss status' }));

    expect(cancelCapture).toHaveBeenCalledOnce();
  });

  it('sizes the rule switcher from content instead of the current overlay viewport', async () => {
    mockContentSize({ width: 840, height: 166 });
    const selectRuleSwitcherPreset = vi.fn<DesktopApi['selectRuleSwitcherPreset']>(async () => {});
    const resizeOverlay = vi.fn<DesktopApi['resizeOverlay']>(async () => {});
    const state: AppState = {
      ...baseState,
      phase: 'idle',
      ruleSwitcher: { mode: 'selecting', selectedRulePresetId: null, message: null },
      polish: {
        ...baseState.polish,
        rulePresets: Array.from({ length: 6 }, (_, index) => ({
          id: `rule-${index + 1}`,
          title: `Rule ${index + 1}`,
          description: 'Keeps the prose goblin pointed at the right target.',
          body: 'Rules',
          bodyHash: 'hash',
          sortOrder: index,
        })),
      },
    };

    render(
      <OverlayApp
        client={createClient(state, { resizeOverlay, selectRuleSwitcherPreset })}
        soundsEnabled={false}
      />,
    );

    const overlay = await screen.findByLabelText('Toph active');
    await waitFor(() => {
      expect(readPillSize(overlay)).toEqual({ width: '840px', height: '168px' });
    });
    expect(resizeOverlay).toHaveBeenLastCalledWith({ width: 872, height: 184 });

    fireEvent.keyDown(window, { key: '6' });
    expect(selectRuleSwitcherPreset).toHaveBeenCalledWith('rule-6');
  });

  it('closes the rule switcher with Escape', async () => {
    const closeRuleSwitcher = vi.fn<DesktopApi['closeRuleSwitcher']>(async () => {});
    render(
      <OverlayApp
        client={createClient(
          {
            ...baseState,
            phase: 'idle',
            ruleSwitcher: { mode: 'selecting', selectedRulePresetId: null, message: null },
          },
          { closeRuleSwitcher },
        )}
        soundsEnabled={false}
      />,
    );

    await screen.findByRole('heading', { name: 'Choose writing rule' });
    fireEvent.keyDown(window, { key: 'Escape' });

    expect(closeRuleSwitcher).toHaveBeenCalledOnce();
  });

  it('closes the rule switcher from the overlay button', async () => {
    const closeRuleSwitcher = vi.fn<DesktopApi['closeRuleSwitcher']>(async () => {});
    render(
      <OverlayApp
        client={createClient(
          {
            ...baseState,
            phase: 'idle',
            ruleSwitcher: { mode: 'selecting', selectedRulePresetId: null, message: null },
          },
          { closeRuleSwitcher },
        )}
        soundsEnabled={false}
      />,
    );

    fireEvent.click(await screen.findByRole('button', { name: 'Close rule switcher' }));

    expect(closeRuleSwitcher).toHaveBeenCalledOnce();
  });

  describe('while the pill changes size', () => {
    const idleState: AppState = { ...baseState, phase: 'idle' };
    const switchingState: AppState = {
      ...idleState,
      ruleSwitcher: { mode: 'selecting', selectedRulePresetId: null, message: null },
    };
    const restingWindow = { width: 300, height: 80 };
    const switcherWindow = { width: 332, height: 184 };

    beforeEach(() => {
      vi.useFakeTimers();
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    async function advance(ms: number) {
      await act(async () => {
        await vi.advanceTimersByTimeAsync(ms);
      });
    }

    it('keeps the window still through an ordinary dictation', async () => {
      mockContentSize({ width: 190, height: 24 });
      const resizeOverlay = vi.fn<DesktopApi['resizeOverlay']>(async () => {});
      const { client, publish } = createLiveClient(idleState, { resizeOverlay });
      render(<OverlayApp client={client} soundsEnabled={false} />);
      await advance(1_000);
      expect(resizeOverlay.mock.calls).toEqual([[restingWindow]]);

      for (const phase of ['listening', 'transcribing', 'polishing', 'copied'] as const) {
        await publish({ ...baseState, phase });
        expect(readPillSize(screen.getByLabelText('Toph active'))).toEqual({
          width: '192px',
          height: '44px',
        });
        await advance(1_000);
      }
      await publish(idleState);
      await advance(1_000);

      expect(readPillSize(screen.getByLabelText('Toph ready'))).toEqual({
        width: '72px',
        height: '8px',
      });
      expect(resizeOverlay).toHaveBeenCalledOnce();
    });

    it.each([
      { phase: 'copied', text: 'Transcription copied' },
      { phase: 'failed', text: 'Failed' },
    ] as const)(
      'sizes the $phase pill for its own text when an output device notice is active',
      async ({ phase, text }) => {
        mockContentSize({ width: 190, height: 24 });
        vi.mocked(playSoundEvent).mockResolvedValue({ fallbackUsed: true });
        let playSound: Parameters<DesktopApi['onSoundEvent']>[0] = () => {};
        const resizeOverlay = vi.fn<DesktopApi['resizeOverlay']>(async () => {});
        const { client, publish } = createLiveClient(baseState, {
          resizeOverlay,
          onSoundEvent: (listener) => {
            playSound = listener;
            return () => {};
          },
        });
        render(<OverlayApp client={client} />);
        await advance(1_000);

        await publish({ ...baseState, phase });
        await act(async () => {
          playSound('done');
        });
        await advance(1_000);

        const overlay = screen.getByLabelText('Toph active');
        expect(screen.getByRole('heading', { name: text })).toBeTruthy();
        expect(readPillSize(overlay)).toEqual({ width: '192px', height: '44px' });
        expect(resizeOverlay.mock.calls).toEqual([[restingWindow]]);

        // The notice is really active: it shows as soon as the result clears.
        await publish(idleState);
        await advance(100);
        expect(
          screen.getByRole('heading', { name: /is unavailable\. Using System Default\./ }),
        ).toBeTruthy();
        expect(readPillSize(overlay).width).toBe('320px');
      },
    );

    it('grows the window before the pill and shrinks it after the pill settles', async () => {
      mockContentSize({ width: 300, height: 166 });
      let finishResize = () => {};
      const resizeOverlay = vi.fn<DesktopApi['resizeOverlay']>(async () => {});
      const { client, publish } = createLiveClient(idleState, { resizeOverlay });
      render(<OverlayApp client={client} soundsEnabled={false} />);
      await advance(1_000);
      resizeOverlay.mockClear();
      resizeOverlay.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finishResize = resolve;
          }),
      );

      await publish(switchingState);
      expect(resizeOverlay.mock.calls).toEqual([[switcherWindow]]);
      expect(readPillSize(screen.getByLabelText('Toph active')).width).toBe('72px');

      await act(async () => {
        finishResize();
      });
      expect(readPillSize(screen.getByLabelText('Toph active')).width).toBe('300px');
      await advance(1_000);

      await publish(idleState);
      expect(readPillSize(screen.getByLabelText('Toph ready')).width).toBe('72px');
      await advance(520);
      expect(resizeOverlay).toHaveBeenCalledOnce();
      await advance(100);
      expect(resizeOverlay.mock.calls).toEqual([[switcherWindow], [restingWindow]]);
    });

    it('does not shrink the window when the pill grows again before settling', async () => {
      mockContentSize({ width: 300, height: 166 });
      const resizeOverlay = vi.fn<DesktopApi['resizeOverlay']>(async () => {});
      const { client, publish } = createLiveClient(switchingState, { resizeOverlay });
      render(<OverlayApp client={client} soundsEnabled={false} />);
      await advance(1_000);

      await publish(idleState);
      await advance(200);
      await publish(switchingState);
      await advance(1_000);

      expect(resizeOverlay.mock.calls).toEqual([[restingWindow], [switcherWindow]]);
    });

    it('still changes the pill when the window cannot be resized', async () => {
      mockContentSize({ width: 300, height: 166 });
      vi.spyOn(console, 'error').mockImplementation(() => {});
      const { client } = createLiveClient(switchingState, {
        resizeOverlay: async () => {
          throw new Error('no window');
        },
      });
      render(<OverlayApp client={client} soundsEnabled={false} />);
      await advance(0);

      expect(readPillSize(screen.getByLabelText('Toph active')).width).toBe('300px');
    });

    it('keeps the last status only until the pill has closed', async () => {
      const { client, publish } = createLiveClient(baseState);
      render(<OverlayApp client={client} soundsEnabled={false} />);
      await advance(1_000);

      await publish(idleState);
      expect(screen.getByText('Transcribing...')).toBeTruthy();
      await advance(1_000);
      expect(screen.queryByText('Transcribing...')).toBeNull();
    });
  });
});
