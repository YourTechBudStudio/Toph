import assert from 'node:assert/strict';
import test from 'node:test';

import { electronLaunchSwitches, withElectronSwitches } from '../../scripts/electron-vite.mjs';

test('runs on X11 when a Linux session has an X server', () => {
  assert.deepEqual(
    electronLaunchSwitches({
      platform: 'linux',
      env: { DISPLAY: ':0', WAYLAND_DISPLAY: 'wayland-0' },
    }),
    ['--ozone-platform=x11'],
  );
});

test('leaves the backend to Electron on Wayland without an X server', () => {
  assert.deepEqual(
    electronLaunchSwitches({ platform: 'linux', env: { WAYLAND_DISPLAY: 'wayland-0' } }),
    [],
  );
  assert.deepEqual(electronLaunchSwitches({ platform: 'linux', env: { DISPLAY: '' } }), []);
});

test('adds no switches on macOS and Windows', () => {
  assert.deepEqual(electronLaunchSwitches({ platform: 'darwin', env: { DISPLAY: ':0' } }), []);
  assert.deepEqual(electronLaunchSwitches({ platform: 'win32', env: {} }), []);
});

test('passes the switches to Electron ahead of any given on the command line', () => {
  assert.deepEqual(withElectronSwitches(['dev'], ['--ozone-platform=x11']), [
    'dev',
    '--',
    '--ozone-platform=x11',
  ]);
  assert.deepEqual(
    withElectronSwitches(['dev', '--', '--ozone-platform=wayland'], ['--ozone-platform=x11']),
    ['dev', '--', '--ozone-platform=x11', '--ozone-platform=wayland'],
  );
  assert.deepEqual(withElectronSwitches(['preview'], []), ['preview']);
});
