import assert from 'node:assert/strict';
import test from 'node:test';

import { readLinuxCurrentDesktop } from '../../src/main/platform/linux/desktop-environment.ts';

test('prefers the original desktop over Electron rewritten XDG_CURRENT_DESKTOP', () => {
  assert.equal(
    readLinuxCurrentDesktop({
      ORIGINAL_XDG_CURRENT_DESKTOP: 'ubuntu:GNOME',
      XDG_CURRENT_DESKTOP: 'Unity',
    }),
    'ubuntu:GNOME',
  );
});

test('falls back to DESKTOP_SESSION when Electron stored the "undefined" sentinel', () => {
  assert.equal(
    readLinuxCurrentDesktop({
      ORIGINAL_XDG_CURRENT_DESKTOP: 'undefined',
      DESKTOP_SESSION: 'gnome',
    }),
    'gnome',
  );
});

test('returns null when no desktop is known', () => {
  assert.equal(readLinuxCurrentDesktop({ ORIGINAL_XDG_CURRENT_DESKTOP: 'undefined' }), null);
});
