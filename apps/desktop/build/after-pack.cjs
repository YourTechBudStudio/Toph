const { chmod, rm, rename, writeFile } = require('node:fs/promises');
const { join } = require('node:path');

module.exports = async function afterPack(context) {
  if (context.electronPlatformName !== 'linux') {
    return;
  }

  const executableName = context.packager.executableName;
  const executablePath = join(context.appOutDir, executableName);
  const binaryPath = `${executablePath}.bin`;

  await rm(binaryPath, { force: true });
  await rename(executablePath, binaryPath);
  await writeFile(
    executablePath,
    `#!/usr/bin/env sh
set -eu

APP_DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
if [ -n "\${ELECTRON_RUN_AS_NODE:-}" ]; then
  exec "$APP_DIR/${executableName}.bin" "$@"
fi

# Electron runs as a native Wayland client by default, and Wayland gives an app no
# way to place a window or keep it above others, which the dictation overlay needs.
# Run on X11 whenever an X server is reachable (XWayland in a Wayland session). The
# switch goes first so one passed on the command line still wins. Keep this rule in
# step with scripts/toph-desktop.sh and apps/desktop/scripts/electron-vite.mjs.
if [ -n "\${DISPLAY:-}" ]; then
  set -- --ozone-platform=x11 "$@"
fi

exec "$APP_DIR/${executableName}.bin" --no-sandbox "$@"
`,
  );
  await chmod(executablePath, 0o755);
};
