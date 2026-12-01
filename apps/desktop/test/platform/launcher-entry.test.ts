import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';

import {
  buildDesktopEntry,
  buildLegacyDesktopEntry,
  linuxLauncherDesktopName,
  linuxLauncherIconName,
  linuxLauncherIconSizes,
  linuxLauncherManagedMarker,
  linuxLauncherWmClass,
  repairLegacyLinuxLauncher,
} from '../../src/main/platform/linux/launcher-entry.ts';

async function createFixture(t: test.TestContext) {
  const root = await mkdtemp(join(tmpdir(), 'toph-launcher-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const home = join(root, 'home');
  const dataHome = join(home, '.local', 'share');
  const appDir = join(root, 'appdir');
  const appImage = join(dataHome, 'toph', 'Toph.AppImage');
  const applications = join(dataHome, 'applications');
  await mkdir(join(dataHome, 'toph'), { recursive: true });
  await mkdir(applications, { recursive: true });
  await writeFile(appImage, 'appimage');
  for (const size of linuxLauncherIconSizes) {
    const iconDir = join(appDir, 'usr', 'share', 'icons', 'hicolor', `${size}x${size}`, 'apps');
    await mkdir(iconDir, { recursive: true });
    await writeFile(join(iconDir, `${linuxLauncherIconName}.png`), `icon-${size}`);
  }
  return {
    root,
    home,
    legacyEntry: buildLegacyDesktopEntry(home),
    dataHome,
    applications,
    legacyPath: join(applications, 'toph.desktop'),
    entryPath: join(applications, linuxLauncherDesktopName),
    env: { APPIMAGE: appImage, APPDIR: appDir } as NodeJS.ProcessEnv,
    appImage,
  };
}

async function exists(path: string) {
  return stat(path).then(
    () => true,
    () => false,
  );
}

const noRefresh = async () => {};

test('replaces the legacy entry with the managed entry and installs icons', async (t) => {
  const fixture = await createFixture(t);
  await writeFile(fixture.legacyPath, fixture.legacyEntry);
  const refreshed: string[] = [];

  const result = await repairLegacyLinuxLauncher({
    env: fixture.env,
    homeDirectory: fixture.home,
    refreshDesktopDatabase: async (directory) => {
      refreshed.push(directory);
    },
  });

  assert.deepEqual(result, { status: 'repaired', desktopEntryPath: fixture.entryPath });
  assert.equal(await exists(fixture.legacyPath), false);
  assert.equal(await readFile(fixture.entryPath, 'utf8'), buildDesktopEntry(fixture.appImage));
  for (const size of linuxLauncherIconSizes) {
    const icon = join(fixture.dataHome, 'icons', 'hicolor', `${size}x${size}`, 'apps', 'Toph.png');
    assert.equal(await readFile(icon, 'utf8'), `icon-${size}`);
  }
  assert.deepEqual(refreshed, [fixture.applications]);
});

test('does nothing without a legacy entry', async (t) => {
  const fixture = await createFixture(t);
  const result = await repairLegacyLinuxLauncher({
    env: fixture.env,
    homeDirectory: fixture.home,
    refreshDesktopDatabase: noRefresh,
  });
  assert.equal(result.status, 'skipped');
  assert.equal(await exists(fixture.entryPath), false);
});

test('does nothing when the AppImage runs from outside the managed location', async (t) => {
  const fixture = await createFixture(t);
  await writeFile(fixture.legacyPath, fixture.legacyEntry);
  const result = await repairLegacyLinuxLauncher({
    env: { ...fixture.env, APPIMAGE: '/home/someone/Downloads/Toph.AppImage' },
    homeDirectory: fixture.home,
    refreshDesktopDatabase: noRefresh,
  });
  assert.equal(result.status, 'skipped');
  assert.equal(await exists(fixture.legacyPath), true);
});

test('finds the legacy install under ~/.local/share and writes under a custom XDG_DATA_HOME', async (t) => {
  const fixture = await createFixture(t);
  await writeFile(fixture.legacyPath, fixture.legacyEntry);
  const customDataHome = join(fixture.root, 'xdg-data');
  const customEntryPath = join(customDataHome, 'applications', linuxLauncherDesktopName);

  const result = await repairLegacyLinuxLauncher({
    env: { ...fixture.env, XDG_DATA_HOME: customDataHome },
    homeDirectory: fixture.home,
    refreshDesktopDatabase: noRefresh,
  });

  assert.deepEqual(result, { status: 'repaired', desktopEntryPath: customEntryPath });
  assert.equal(await readFile(customEntryPath, 'utf8'), buildDesktopEntry(fixture.appImage));
  assert.equal(
    await exists(join(customDataHome, 'icons', 'hicolor', '512x512', 'apps', 'Toph.png')),
    true,
  );
  assert.equal(await exists(fixture.legacyPath), false);
});

test('leaves a customized legacy entry alone', async (t) => {
  const fixture = await createFixture(t);
  const customized = fixture.legacyEntry.replace(/^Exec=(.*)$/m, 'Exec=$1 --toggle-capture');
  await writeFile(fixture.legacyPath, customized);

  const result = await repairLegacyLinuxLauncher({
    env: fixture.env,
    homeDirectory: fixture.home,
    refreshDesktopDatabase: noRefresh,
  });

  assert.equal(result.status, 'skipped');
  assert.equal(await readFile(fixture.legacyPath, 'utf8'), customized);
  assert.equal(await exists(fixture.entryPath), false);
});

test('leaves an unmanaged entry with the same name alone', async (t) => {
  const fixture = await createFixture(t);
  await writeFile(fixture.legacyPath, fixture.legacyEntry);
  await writeFile(fixture.entryPath, '[Desktop Entry]\nName=Custom\n');
  const result = await repairLegacyLinuxLauncher({
    env: fixture.env,
    homeDirectory: fixture.home,
    refreshDesktopDatabase: noRefresh,
  });
  assert.equal(result.status, 'skipped');
  assert.equal(await readFile(fixture.entryPath, 'utf8'), '[Desktop Entry]\nName=Custom\n');
  assert.equal(await exists(fixture.legacyPath), true);
});

test('rewrites an incomplete managed entry before removing the legacy entry', async (t) => {
  const fixture = await createFixture(t);
  await writeFile(fixture.legacyPath, fixture.legacyEntry);
  await writeFile(fixture.entryPath, `[Desktop Entry]\nName=Toph\n${linuxLauncherManagedMarker}\n`);
  const result = await repairLegacyLinuxLauncher({
    env: fixture.env,
    homeDirectory: fixture.home,
    refreshDesktopDatabase: noRefresh,
  });
  assert.equal(result.status, 'repaired');
  assert.equal(await readFile(fixture.entryPath, 'utf8'), buildDesktopEntry(fixture.appImage));
  assert.equal(await exists(fixture.legacyPath), false);
});

for (const [label, toOtherEntry] of [
  ['Exec=', (entry: string) => entry],
  ['Exec = (spaces around =)', (entry: string) => entry.replace(/^Exec=/m, 'Exec = ')],
  ['Exec=\\t(tab after =)', (entry: string) => entry.replace(/^Exec=/m, 'Exec=\t')],
] as const) {
  test(`leaves another install registered under a custom XDG_DATA_HOME alone (${label})`, async (t) => {
    const fixture = await createFixture(t);
    await writeFile(fixture.legacyPath, fixture.legacyEntry);
    const customDataHome = join(fixture.root, 'xdg-data');
    const otherAppImage = join(customDataHome, 'toph', 'Toph.AppImage');
    const otherEntry = toOtherEntry(buildDesktopEntry(otherAppImage));
    const otherEntryPath = join(customDataHome, 'applications', linuxLauncherDesktopName);
    const otherIconPath = join(customDataHome, 'icons', 'hicolor', '512x512', 'apps', 'Toph.png');
    await mkdir(dirname(otherEntryPath), { recursive: true });
    await mkdir(dirname(otherIconPath), { recursive: true });
    await writeFile(otherEntryPath, otherEntry);
    await writeFile(otherIconPath, 'other-icon');

    const result = await repairLegacyLinuxLauncher({
      env: { ...fixture.env, XDG_DATA_HOME: customDataHome },
      homeDirectory: fixture.home,
      refreshDesktopDatabase: noRefresh,
    });

    assert.equal(result.status, 'skipped');
    assert.equal(await readFile(otherEntryPath, 'utf8'), otherEntry);
    assert.equal(await readFile(otherIconPath, 'utf8'), 'other-icon');
    assert.equal(await readFile(fixture.legacyPath, 'utf8'), fixture.legacyEntry);
  });
}

test('removes the legacy entry when the managed entry already launches this AppImage', async (t) => {
  const fixture = await createFixture(t);
  await writeFile(fixture.legacyPath, fixture.legacyEntry);
  await writeFile(fixture.entryPath, buildDesktopEntry(fixture.appImage));

  const result = await repairLegacyLinuxLauncher({
    env: fixture.env,
    homeDirectory: fixture.home,
    refreshDesktopDatabase: noRefresh,
  });

  assert.equal(result.status, 'repaired');
  assert.equal(await readFile(fixture.entryPath, 'utf8'), buildDesktopEntry(fixture.appImage));
  assert.equal(await exists(fixture.legacyPath), false);
});

test('treats this AppImage\'s entry written as "Exec = …" as its own', async (t) => {
  const fixture = await createFixture(t);
  await writeFile(fixture.legacyPath, fixture.legacyEntry);
  await writeFile(
    fixture.entryPath,
    buildDesktopEntry(fixture.appImage).replace(/^Exec=/m, 'Exec = '),
  );

  const result = await repairLegacyLinuxLauncher({
    env: fixture.env,
    homeDirectory: fixture.home,
    refreshDesktopDatabase: noRefresh,
  });

  assert.equal(result.status, 'repaired');
  assert.equal(await readFile(fixture.entryPath, 'utf8'), buildDesktopEntry(fixture.appImage));
  assert.equal(await exists(fixture.legacyPath), false);
});

test('ignores a legacy entry that is a symlink', async (t) => {
  const fixture = await createFixture(t);
  const target = join(fixture.home, 'elsewhere.desktop');
  await writeFile(target, fixture.legacyEntry);
  await symlink(target, fixture.legacyPath);
  const result = await repairLegacyLinuxLauncher({
    env: fixture.env,
    homeDirectory: fixture.home,
    refreshDesktopDatabase: noRefresh,
  });
  assert.equal(result.status, 'skipped');
});

test('escapes the Exec path like the install script', () => {
  // Expected value produced by the sed pipeline in install-toph-linux.sh.
  const entry = buildDesktopEntry('/home/a b/$x%"q`\\/Toph.AppImage');
  assert.ok(entry.includes('Exec="/home/a b/\\\\$x%%\\\\"q\\\\`\\\\\\\\/Toph.AppImage"\n'));
});

test('stays in sync with install-toph-linux.sh', async () => {
  const script = await readFile(
    new URL('../../build/install-toph-linux.sh', import.meta.url),
    'utf8',
  );
  const scriptValue = (name: string) => script.match(new RegExp(`^${name}='([^']*)'$`, 'm'))?.[1];

  assert.equal(scriptValue('DESKTOP_NAME'), linuxLauncherDesktopName);
  assert.equal(scriptValue('WM_CLASS'), linuxLauncherWmClass);
  assert.equal(scriptValue('ICON_NAME'), linuxLauncherIconName);
  assert.equal(scriptValue('ICON_SIZES'), linuxLauncherIconSizes.join(' '));
  assert.equal(scriptValue('MANAGED_MARKER'), linuxLauncherManagedMarker);
});
