// Writes the minimum macOS version into the macOS update manifest.
//
// electron-builder records the minimum macOS version in the app's Info.plist
// (LSMinimumSystemVersion, inherited from Electron) but not in latest-mac.yml.
// Without it, the updater in an installed Toph offers every release, including
// one whose Electron no longer starts on that Mac. With `minimumSystemVersion`
// in the manifest, the updater leaves such a Mac on its working version.
//
// The floor is read from the packaged app, so it follows Electron's own
// requirement on every upgrade and is never maintained by hand.
//
// It has to run after electron-builder, because the manifest is written after
// every electron-builder hook has finished. build/package-desktop.cjs does that.

const { existsSync, readdirSync, readFileSync, writeFileSync } = require('node:fs');
const { dirname, join } = require('node:path');

// The Darwin kernel major version of each macOS major version. Extend it only
// with a pairing confirmed on a real system: a wrong entry either strands Macs
// that could run the update or offers it to Macs that cannot.
const DARWIN_MAJOR_BY_MACOS_MAJOR = new Map([
  [11, 20],
  [12, 21],
  [13, 22],
  [14, 23],
  [15, 24],
]);

/**
 * The Darwin kernel version that marks the start of a macOS major release. The
 * updater compares the manifest's floor with os.release(), which is the kernel
 * version, not the macOS version: macOS 13.0 is Darwin 22.
 *
 * Only a whole major release has a floor here. Point releases do not map onto
 * kernel versions by any fixed rule, so a requirement such as 13.5 is refused
 * instead of being rounded down to a floor that admits 13.0.
 */
function darwinVersionForMacOs(macOsVersion) {
  const match = /^(\d+)(?:\.(\d+))?(?:\.(\d+))?$/.exec(macOsVersion);
  if (!match) {
    throw new Error(`Cannot read the macOS version "${macOsVersion}".`);
  }

  const [major, minor, patch] = match.slice(1).map((part) => Number(part ?? 0));
  const darwinMajor = DARWIN_MAJOR_BY_MACOS_MAJOR.get(major);
  if (darwinMajor === undefined || minor !== 0 || patch !== 0) {
    throw new Error(
      `No verified Darwin kernel version is known for macOS ${macOsVersion}. ` +
        'Add it to build/stamp-mac-update-floor.cjs before releasing.',
    );
  }

  return `${darwinMajor}.0.0`;
}

function readMinimumMacOsVersion(infoPlist) {
  const match = /<key>LSMinimumSystemVersion<\/key>\s*<string>([^<]+)<\/string>/.exec(infoPlist);
  if (!match) {
    throw new Error('The packaged app does not declare LSMinimumSystemVersion.');
  }

  return match[1].trim();
}

/** The manifest text with `minimumSystemVersion` set to the given Darwin version. */
function stampManifest(manifest, darwinVersion) {
  const withoutFloor = manifest.replace(/^minimumSystemVersion:.*\r?\n?/m, '');
  const separator = withoutFloor.endsWith('\n') ? '' : '\n';
  return `${withoutFloor}${separator}minimumSystemVersion: ${darwinVersion}\n`;
}

function findPackagedInfoPlists(outputDirectory) {
  return readdirSync(outputDirectory, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && entry.name.startsWith('mac'))
    .flatMap((architecture) =>
      readdirSync(join(outputDirectory, architecture.name), { withFileTypes: true })
        .filter((entry) => entry.isDirectory() && entry.name.endsWith('.app'))
        .map((app) => join(outputDirectory, architecture.name, app.name, 'Contents', 'Info.plist')),
    )
    .filter((infoPlistPath) => existsSync(infoPlistPath));
}

/**
 * Stamps the macOS update manifest at `manifestPath` with the floor of the apps
 * packaged beside it, and returns that floor. A manifest that cannot be given a
 * floor is an error and is left as it was.
 */
function stampMacUpdateManifest(manifestPath) {
  const outputDirectory = dirname(manifestPath);
  const infoPlistPaths = findPackagedInfoPlists(outputDirectory);
  if (infoPlistPaths.length === 0) {
    throw new Error(`No packaged macOS app was found in ${outputDirectory}.`);
  }

  const minimumVersions = new Set(
    infoPlistPaths.map((infoPlistPath) =>
      readMinimumMacOsVersion(readFileSync(infoPlistPath, 'utf8')),
    ),
  );
  if (minimumVersions.size !== 1) {
    throw new Error(
      `The packaged macOS apps disagree on the minimum macOS version: ${[...minimumVersions].join(', ')}.`,
    );
  }

  const [macOsVersion] = minimumVersions;
  const darwinVersion = darwinVersionForMacOs(macOsVersion);
  writeFileSync(manifestPath, stampManifest(readFileSync(manifestPath, 'utf8'), darwinVersion));
  return { macOsVersion, darwinVersion };
}

module.exports = {
  darwinVersionForMacOs,
  readMinimumMacOsVersion,
  stampManifest,
  stampMacUpdateManifest,
};
