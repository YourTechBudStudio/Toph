import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import macUpdateFloor from '../../build/stamp-mac-update-floor.cjs';

const { darwinVersionForMacOs, readMinimumMacOsVersion, stampManifest, stampMacUpdateManifest } =
  macUpdateFloor;

const manifest = `version: 0.2.0
files:
  - url: Toph-0.2.0-mac-arm64.zip
    sha512: abc
    size: 1
path: Toph-0.2.0-mac-arm64.zip
sha512: abc
releaseDate: '2026-11-30T00:00:00.000Z'
`;

function infoPlist(minimumVersion: string | null) {
  return `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0">
  <dict>
    <key>CFBundleName</key>
    <string>Toph</string>
${
  minimumVersion === null
    ? ''
    : `    <key>LSMinimumSystemVersion</key>\n    <string>${minimumVersion}</string>\n`
}  </dict>
</plist>
`;
}

async function createDist(apps: Record<string, string | null>) {
  const dist = await mkdtemp(join(tmpdir(), 'toph-mac-floor-'));
  for (const [architectureDirectory, minimumVersion] of Object.entries(apps)) {
    const contents = join(dist, architectureDirectory, 'Toph.app', 'Contents');
    await mkdir(contents, { recursive: true });
    await writeFile(join(contents, 'Info.plist'), infoPlist(minimumVersion));
  }
  await writeFile(join(dist, 'latest-mac.yml'), manifest);

  return dist;
}

test('maps a macOS major release to the Darwin kernel version the updater compares', () => {
  assert.equal(darwinVersionForMacOs('11.0'), '20.0.0');
  assert.equal(darwinVersionForMacOs('12'), '21.0.0');
  assert.equal(darwinVersionForMacOs('13.0'), '22.0.0');
  assert.equal(darwinVersionForMacOs('14.0.0'), '23.0.0');
  assert.equal(darwinVersionForMacOs('15.0'), '24.0.0');
});

test('refuses a macOS floor it has no verified Darwin version for', () => {
  // A point release rounded down to its major would offer the update to 13.0.
  assert.throws(() => darwinVersionForMacOs('13.5'), /No verified Darwin kernel version/);
  assert.throws(() => darwinVersionForMacOs('13.0.1'), /No verified Darwin kernel version/);
  assert.throws(() => darwinVersionForMacOs('10.15'), /No verified Darwin kernel version/);
  assert.throws(() => darwinVersionForMacOs('26.0'), /No verified Darwin kernel version/);
  assert.throws(() => darwinVersionForMacOs('ventura'), /Cannot read/);
});

test('reads the minimum macOS version from a packaged Info.plist', () => {
  assert.equal(readMinimumMacOsVersion(infoPlist('13.0')), '13.0');
  assert.throws(() => readMinimumMacOsVersion(infoPlist(null)), /LSMinimumSystemVersion/);
});

test('stamps the floor once, replacing an earlier value', () => {
  const stamped = stampManifest(manifest, '22.0.0');
  assert.equal(stamped, `${manifest}minimumSystemVersion: 22.0.0\n`);
  assert.equal(stampManifest(stamped, '23.0.0'), `${manifest}minimumSystemVersion: 23.0.0\n`);
  assert.equal(
    stampManifest(manifest.trimEnd(), '22.0.0'),
    `${manifest}minimumSystemVersion: 22.0.0\n`,
  );
});

test('stamps the manifest with the floor of the packaged apps', async () => {
  const dist = await createDist({ 'mac-arm64': '13.0', mac: '13.0' });

  try {
    const stamped = stampMacUpdateManifest(join(dist, 'latest-mac.yml'));

    assert.deepEqual(stamped, { macOsVersion: '13.0', darwinVersion: '22.0.0' });
    assert.equal(
      await readFile(join(dist, 'latest-mac.yml'), 'utf8'),
      `${manifest}minimumSystemVersion: 22.0.0\n`,
    );
  } finally {
    await rm(dist, { recursive: true, force: true });
  }
});

test('refuses to stamp when the build cannot vouch for one floor', async () => {
  const disagreeing = await createDist({ 'mac-arm64': '13.0', mac: '12.0' });
  const pointRelease = await createDist({ 'mac-arm64': '13.5' });
  const undeclared = await createDist({ 'mac-arm64': null });
  const noApp = await createDist({});
  const stamp = (dist: string) => stampMacUpdateManifest(join(dist, 'latest-mac.yml'));

  try {
    assert.throws(() => stamp(disagreeing), /disagree/);
    assert.throws(() => stamp(pointRelease), /No verified Darwin kernel version/);
    assert.throws(() => stamp(undeclared), /LSMinimumSystemVersion/);
    assert.throws(() => stamp(noApp), /No packaged macOS app/);
    for (const dist of [disagreeing, pointRelease, undeclared, noApp]) {
      assert.equal(await readFile(join(dist, 'latest-mac.yml'), 'utf8'), manifest);
    }
  } finally {
    for (const dist of [disagreeing, pointRelease, undeclared, noApp]) {
      await rm(dist, { recursive: true, force: true });
    }
  }
});
