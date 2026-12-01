// Packages Toph with electron-builder. Every packaging script goes through here.
//
//   node build/package-desktop.cjs [electron-builder build arguments]
//
// It runs electron-builder's build with the caller's arguments and adds two
// guarantees to it:
//
// - electron-builder never publishes. It writes the update manifests as its very
//   last step and would upload them as written, before the macOS manifest has
//   its minimum OS version. Left to its defaults it publishes by itself on a
//   tagged CI build. Releases are uploaded by .github/workflows/release.yml
//   after this script has finished.
// - Every macOS update manifest the build writes leaves this script with its
//   minimum OS version, wherever the build put it and whatever it is called, or
//   the script fails (see build/stamp-mac-update-floor.cjs).
//
// Both are enforced on what electron-builder acts on (its parsed options, and
// the manifests it announces as it writes them), not on the text of the command
// line or on file names, so no way of spelling the arguments or naming the
// artifacts gets around them.

const { existsSync } = require('node:fs');
const { dirname, extname } = require('node:path');

const { stampMacUpdateManifest } = require('./stamp-mac-update-floor.cjs');

const BUILDER_ENV_FILE = 'electron-builder.env';

class PackagingArgumentError extends Error {}

/**
 * The options electron-builder's build receives for `args`: the caller's, parsed
 * by electron-builder's own command line, with publishing turned off.
 */
function buildOptions(args) {
  // electron-builder exposes its build command's argument parser only here.
  const { configureBuildCommand, createYargs } = require('electron-builder/out/builder');
  let parsed;
  try {
    parsed = configureBuildCommand(createYargs())
      .strict()
      .exitProcess(false)
      .fail((message, error) => {
        throw error ?? new Error(message);
      })
      .parse(args);
  } catch (error) {
    throw new PackagingArgumentError(error.message);
  }

  // Anything left over is not a build argument: another electron-builder command
  // such as `publish`, or text after a `--` separator that the parser set aside.
  if (parsed._.length > 0) {
    throw new PackagingArgumentError(
      `Unexpected arguments: ${parsed._.join(' ')}. Pass electron-builder build options only, without a "--" separator.`,
    );
  }
  if (parsed.publish !== undefined && parsed.publish !== 'never') {
    throw new PackagingArgumentError(
      `electron-builder must not publish Toph (got --publish ${parsed.publish}). ` +
        'The release workflow uploads the artifacts once the macOS update manifest has its minimum OS version.',
    );
  }

  return { ...parsed, publish: 'never', p: 'never' };
}

/**
 * Collects the macOS update manifests `packager` writes during its build.
 *
 * electron-builder announces every file it creates. An update manifest is the
 * one kind it announces without a target, and the announcement names the
 * platform it belongs to, so nothing here depends on what the manifest or the
 * artifacts it lists are called.
 */
function trackMacUpdateManifests(packager) {
  const { Platform } = require('electron-builder');
  const manifestPaths = new Set();
  packager.onArtifactCreated((event) => {
    if (
      event.file &&
      event.target == null &&
      event.packager?.platform === Platform.MAC &&
      extname(event.file) === '.yml'
    ) {
      manifestPaths.add(event.file);
    }
  });

  return manifestPaths;
}

/**
 * Runs electron-builder's build for parsed build options and resolves to the
 * macOS update manifests it wrote.
 */
async function runElectronBuilder(parsedOptions) {
  const { Packager } = require('electron-builder');
  const { normalizeOptions } = require('electron-builder/out/builder');
  // electron-builder's own build() creates its packager internally. The build
  // that accepts one lives in its app-builder-lib dependency, resolved from
  // electron-builder so both use the same copy.
  const { build } = require(
    require.resolve('app-builder-lib', {
      paths: [dirname(require.resolve('electron-builder/package.json'))],
    }),
  );

  const options = normalizeOptions(parsedOptions);
  const packager = new Packager(options);
  const manifestPaths = trackMacUpdateManifests(packager);
  await build(options, packager);
  return [...manifestPaths];
}

/**
 * Builds with `args`, then stamps the macOS update manifests the build wrote.
 * `runBuild` receives the parsed build options and resolves to those manifests.
 * Resolves to the process exit code.
 */
async function packageDesktop({ args, runBuild = runElectronBuilder, log = console }) {
  let options;
  try {
    options = buildOptions(args);
  } catch (error) {
    if (!(error instanceof PackagingArgumentError)) {
      throw error;
    }

    log.error(`package-desktop: ${error.message}`);
    return 2;
  }
  if (options.help || options.version) {
    return 0;
  }

  let manifestPaths;
  try {
    manifestPaths = await runBuild(options);
  } catch (error) {
    log.error(`package-desktop: electron-builder failed. ${error?.stack ?? error}`);
    return 1;
  }

  try {
    for (const manifestPath of manifestPaths) {
      const stamped = stampMacUpdateManifest(manifestPath);
      log.log(
        `Stamped ${manifestPath}: updates require macOS ${stamped.macOsVersion} (Darwin ${stamped.darwinVersion}).`,
      );
    }
  } catch (error) {
    log.error(
      `package-desktop: a macOS update manifest has no minimum OS version. ${error.message}`,
    );
    return 1;
  }

  return 0;
}

module.exports = { buildOptions, packageDesktop, trackMacUpdateManifests };

if (require.main === module) {
  // electron-builder's own command line reads this file before it builds.
  if (existsSync(BUILDER_ENV_FILE)) {
    process.loadEnvFile(BUILDER_ENV_FILE);
  }

  packageDesktop({ args: process.argv.slice(2) }).then(
    (exitCode) => process.exit(exitCode),
    (error) => {
      console.error(error);
      process.exit(1);
    },
  );
}
