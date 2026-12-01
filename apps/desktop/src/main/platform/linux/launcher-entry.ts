import { execFile } from 'node:child_process';
import {
  chmod,
  copyFile,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  rename,
  rm,
  writeFile,
} from 'node:fs/promises';
import { dirname, join } from 'node:path';

/**
 * Upgrades the launcher entry left behind by Toph's original Linux install steps.
 *
 * Those steps wrote `toph.desktop` without `Icon=` or `StartupWMClass=`, so the
 * GNOME dock shows a generic icon and does not match the running window to the
 * launcher. The in-app updater only replaces the AppImage, so those installs never
 * pick up the fixed entry that `build/install-toph-linux.sh` writes. On launch,
 * this writes the same entry and icons that script does and removes the old file.
 *
 * The generated entry and icon layout mirror `apps/desktop/build/install-toph-linux.sh`,
 * and a test checks the shared constants stay in sync. Deciding when to act is
 * deliberately stricter than the script, because this runs without the user asking:
 * it removes only an unmodified README-template `toph.desktop`, and never takes
 * over a managed entry that launches a different AppImage.
 */

export const linuxLauncherDesktopName = 'studio.yourtechbud.toph.desktop';
export const linuxLauncherWmClass = 'studio.yourtechbud.toph';
export const linuxLauncherIconName = 'Toph';
export const linuxLauncherIconSizes = [16, 24, 32, 48, 64, 128, 256, 512] as const;
export const linuxLauncherManagedMarker = 'X-Toph-Managed=true';

export type LinuxLauncherRepairResult =
  | { status: 'repaired'; desktopEntryPath: string }
  | { status: 'skipped'; reason: string };

export interface LinuxLauncherRepairOptions {
  env: NodeJS.ProcessEnv;
  homeDirectory: string;
  /** Refreshes the launcher cache; failures are ignored. Defaults to update-desktop-database. */
  refreshDesktopDatabase?: (applicationsDirectory: string) => Promise<void>;
}

/**
 * Only acts when the original README install is still in place: the running
 * AppImage is `~/.local/share/toph/Toph.AppImage` and
 * `~/.local/share/applications/toph.desktop` is byte-for-byte the entry those
 * steps wrote. Those steps hard-coded `~/.local/share`, so the legacy paths are
 * checked there whatever `XDG_DATA_HOME` says; the replacement goes under the
 * active data home, which is where the launcher reads entries and icons.
 *
 * An entry that differs from the template (for example one a user edited to add
 * `--toggle-capture`) is left alone, as is an AppImage run from anywhere else.
 */
export async function repairLegacyLinuxLauncher(
  options: LinuxLauncherRepairOptions,
): Promise<LinuxLauncherRepairResult> {
  const { env } = options;
  const appImagePath = env.APPIMAGE;
  const appDirectory = env.APPDIR;
  if (!appImagePath || !appDirectory) {
    return { status: 'skipped', reason: 'not running from an AppImage' };
  }

  const legacyDataHome = join(options.homeDirectory, '.local', 'share');
  if (appImagePath !== join(legacyDataHome, 'toph', 'Toph.AppImage')) {
    return { status: 'skipped', reason: 'AppImage is not at the legacy install location' };
  }

  const legacyDesktopPath = join(legacyDataHome, 'applications', 'toph.desktop');
  if (!(await isUnmodifiedLegacyDesktopEntry(legacyDesktopPath, options.homeDirectory))) {
    return { status: 'skipped', reason: 'no unmodified legacy launcher entry' };
  }

  const dataHome = env.XDG_DATA_HOME?.startsWith('/') ? env.XDG_DATA_HOME : legacyDataHome;
  const applicationsDirectory = join(dataHome, 'applications');

  const desktopEntryPath = join(applicationsDirectory, linuxLauncherDesktopName);
  const existingEntry = await readRegularFile(desktopEntryPath);
  if (existingEntry === 'not-regular') {
    return { status: 'skipped', reason: `${desktopEntryPath} is not a regular file` };
  }
  if (existingEntry !== null && !hasLine(existingEntry, linuxLauncherManagedMarker)) {
    return { status: 'skipped', reason: `${desktopEntryPath} was not created by Toph` };
  }
  // With a custom XDG_DATA_HOME, the install script may have registered a separate
  // AppImage there. That launcher and its icons belong to the other install, so
  // the legacy one must not take them over.
  if (existingEntry !== null && launchesOtherAppImage(existingEntry, appImagePath)) {
    return { status: 'skipped', reason: `${desktopEntryPath} launches a different AppImage` };
  }

  const iconsRoot = join(dataHome, 'icons', 'hicolor');
  for (const size of linuxLauncherIconSizes) {
    const iconPath = iconPathUnder(iconsRoot, size);
    if ((await pathKind(iconPath)) === 'other') {
      return { status: 'skipped', reason: `${iconPath} is not a regular file` };
    }
  }

  // Icons first and the entry last, so the launcher never references a missing icon.
  for (const size of linuxLauncherIconSizes) {
    const source = iconPathUnder(join(appDirectory, 'usr', 'share', 'icons', 'hicolor'), size);
    await replaceFileAtomically(iconPathUnder(iconsRoot, size), (stagedPath) =>
      copyFile(source, stagedPath),
    );
  }
  // A managed entry for this AppImage (or one with no Exec line at all) is always
  // rewritten, as the install script does, so a stale or damaged one is never what
  // remains once the legacy entry is gone.
  await replaceFileAtomically(desktopEntryPath, (stagedPath) =>
    writeFile(stagedPath, buildDesktopEntry(appImagePath)),
  );
  await rm(legacyDesktopPath, { force: true });

  await (options.refreshDesktopDatabase ?? runUpdateDesktopDatabase)(applicationsDirectory).catch(
    () => {},
  );

  return { status: 'repaired', desktopEntryPath };
}

/** The entry the original README heredoc wrote, with `$HOME` expanded. */
export function buildLegacyDesktopEntry(homeDirectory: string) {
  return [
    '[Desktop Entry]',
    'Name=Toph',
    `Exec=${homeDirectory}/.local/bin/toph`,
    'Type=Application',
    'Terminal=false',
    'Categories=Utility;',
    '',
  ].join('\n');
}

async function isUnmodifiedLegacyDesktopEntry(path: string, homeDirectory: string) {
  const content = await readRegularFile(path);
  return content === buildLegacyDesktopEntry(homeDirectory);
}

/** Builds the entry byte-for-byte as install-toph-linux.sh writes it. */
export function buildDesktopEntry(appImagePath: string) {
  return [
    '[Desktop Entry]',
    'Version=1.0',
    'Type=Application',
    'Name=Toph',
    'Comment=Toph is a modern dictation software',
    `Exec="${escapeDesktopExecPath(appImagePath)}"`,
    `Icon=${linuxLauncherIconName}`,
    'Categories=Utility;',
    'Terminal=false',
    `StartupWMClass=${linuxLauncherWmClass}`,
    linuxLauncherManagedMarker,
    '',
  ].join('\n');
}

/**
 * True when the entry has an Exec key, in any group, whose value is not the one
 * Toph writes for `appImagePath`. The Desktop Entry spec allows whitespace around
 * `=`, so the key is matched with that in mind; anything ambiguous counts as other.
 */
function launchesOtherAppImage(entry: string, appImagePath: string) {
  const ownExecValue = `"${escapeDesktopExecPath(appImagePath)}"`;
  return entry.split(/\r?\n/).some((line) => {
    const match = /^\s*Exec\s*=(.*)$/.exec(line);
    return match !== null && match[1].trim() !== ownExecValue;
  });
}

// Desktop Entry Exec values are quoted with \, ", ` and $ escaped and % doubled,
// then backslashes are escaped again for the string value type.
function escapeDesktopExecPath(path: string) {
  const quoted = path.replace(/[\\"`$]/g, (character) => `\\${character}`).replaceAll('%', '%%');
  return quoted.replaceAll('\\', '\\\\');
}

function iconPathUnder(hicolorRoot: string, size: number) {
  return join(hicolorRoot, `${size}x${size}`, 'apps', `${linuxLauncherIconName}.png`);
}

function hasLine(content: string, line: string) {
  return content.split('\n').includes(line);
}

async function pathKind(path: string): Promise<'missing' | 'file' | 'other'> {
  try {
    const stats = await lstat(path);
    return stats.isFile() ? 'file' : 'other';
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return 'missing';
    }
    throw error;
  }
}

async function readRegularFile(path: string): Promise<string | null | 'not-regular'> {
  const kind = await pathKind(path);
  if (kind === 'missing') {
    return null;
  }
  if (kind === 'other') {
    return 'not-regular';
  }
  return readFile(path, 'utf8');
}

/** Stages the file beside its destination and renames it into place. */
async function replaceFileAtomically(
  destination: string,
  writeStaged: (stagedPath: string) => Promise<void>,
) {
  await mkdir(dirname(destination), { recursive: true });
  const stagingDirectory = await mkdtemp(join(dirname(destination), '.toph-staging-'));
  try {
    const stagedPath = join(stagingDirectory, 'file');
    await writeStaged(stagedPath);
    await chmod(stagedPath, 0o644);
    await rename(stagedPath, destination);
  } finally {
    await rm(stagingDirectory, { recursive: true, force: true });
  }
}

function runUpdateDesktopDatabase(applicationsDirectory: string) {
  return new Promise<void>((resolve, reject) => {
    execFile('update-desktop-database', [applicationsDirectory], (error) =>
      error ? reject(error) : resolve(),
    );
  });
}
