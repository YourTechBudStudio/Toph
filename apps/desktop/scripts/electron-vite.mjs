// Runs electron-vite for `dev` and `preview` with the Electron switches Toph's
// other launchers add, so a development run starts the way a shipped one does.
//
//   node scripts/electron-vite.mjs dev [electron-vite options] [-- electron switches]

import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

/**
 * Electron runs as a native Wayland client by default, and Wayland gives an app
 * no way to place a window or keep it above others, which the dictation overlay
 * needs. Run on X11 whenever an X server is reachable (XWayland in a Wayland
 * session), and leave the choice to Electron when there is none.
 *
 * Keep this rule in step with the packaged launcher (build/after-pack.cjs) and
 * scripts/toph-desktop.sh at the repo root.
 */
export function electronLaunchSwitches({ platform, env }) {
  return platform === 'linux' && env.DISPLAY ? ['--ozone-platform=x11'] : [];
}

/**
 * The electron-vite arguments with Toph's switches placed first after `--`, so
 * a switch passed on the command line still wins.
 */
export function withElectronSwitches(args, switches) {
  if (switches.length === 0) {
    return args;
  }

  const separator = args.indexOf('--');
  if (separator === -1) {
    return [...args, '--', ...switches];
  }

  return [...args.slice(0, separator + 1), ...switches, ...args.slice(separator + 1)];
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const args = withElectronSwitches(
    process.argv.slice(2),
    electronLaunchSwitches({ platform: process.platform, env: process.env }),
  );
  const packagePath = createRequire(import.meta.url).resolve('electron-vite/package.json');
  const { bin } = JSON.parse(readFileSync(packagePath, 'utf8'));

  // electron-vite's command line reads process.argv, so it runs in this process.
  process.argv = [...process.argv.slice(0, 2), ...args];
  await import(pathToFileURL(join(dirname(packagePath), bin['electron-vite'])).href);
}
