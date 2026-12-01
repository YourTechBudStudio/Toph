import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import packageDesktopModule from '../../build/package-desktop.cjs';

const { buildOptions, packageDesktop, trackMacUpdateManifests } = packageDesktopModule;
const require = createRequire(import.meta.url);

function macManifest(artifactNames: string[]) {
  return `version: 0.2.0
files:
${artifactNames.map((name) => `  - url: ${name}\n    sha512: abc\n    size: 1`).join('\n')}
path: ${artifactNames[0]}
sha512: abc
releaseDate: '2026-11-30T00:00:00.000Z'
`;
}

function infoPlist(minimumVersion: string) {
  return `<plist version="1.0"><dict>
    <key>LSMinimumSystemVersion</key>
    <string>${minimumVersion}</string>
  </dict></plist>
`;
}

/**
 * Writes what a macOS build leaves in its output directory and returns the
 * manifest it wrote. The names mirror a product name with a space in it:
 * electron-builder keeps the space on disk and lists the GitHub-safe name, so
 * the manifest never names a file that exists.
 */
async function writeMacBuild(outputDirectory: string, minimumMacOs = '13.0') {
  const contents = join(outputDirectory, 'mac-arm64', 'Toph Preview.app', 'Contents');
  const manifestPath = join(outputDirectory, 'latest-mac.yml');
  await mkdir(contents, { recursive: true });
  await writeFile(join(contents, 'Info.plist'), infoPlist(minimumMacOs));
  await writeFile(join(outputDirectory, 'Toph Preview-0.2.0-mac-arm64.zip'), '');
  await writeFile(manifestPath, macManifest(['Toph-Preview-0.2.0-mac-arm64.zip']));

  return manifestPath;
}

/**
 * Runs the packaging entry point with a stand-in for the electron-builder run,
 * which resolves to the macOS update manifests the build wrote.
 */
async function runPackaging(
  args: string[],
  runBuild: (options: Record<string, unknown>) => Promise<string[]>,
) {
  const builds: Array<Record<string, unknown>> = [];
  const errors: string[] = [];
  const exitCode = await packageDesktop({
    args,
    log: { log() {}, error: (message: string) => errors.push(message) },
    runBuild(options: Record<string, unknown>) {
      builds.push(options);
      return runBuild(options);
    },
  });

  return { exitCode, builds, errors };
}

async function withTemporaryDirectory(run: (directory: string) => Promise<void>) {
  const directory = await mkdtemp(join(tmpdir(), 'toph-packaging-'));
  try {
    await run(directory);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

/** What electron-builder itself decides about publishing for parsed build options. */
function publishDecision(parsedOptions: Record<string, unknown>) {
  const { Packager, PublishManager } = require('electron-builder');
  const { normalizeOptions } = require('electron-builder/out/builder');
  const options = normalizeOptions(parsedOptions);
  return {
    policy: options.publish,
    publishes: new PublishManager(new Packager(options), options).isPublish,
  };
}

function parseAsElectronBuilderCli(args: string[]) {
  const { configureBuildCommand, createYargs } = require('electron-builder/out/builder');
  return configureBuildCommand(createYargs()).strict().exitProcess(false).parse(args);
}

/** Runs `check` as electron-builder would see a CI build of a release tag. */
function inTaggedCiBuild(check: () => void) {
  const simulated = {
    GITHUB_REF_TYPE: 'tag',
    GITHUB_REF_NAME: 'v0.2.0',
    PUBLISH_FOR_PULL_REQUEST: 'true',
  };
  const previous = Object.fromEntries(Object.keys(simulated).map((key) => [key, process.env[key]]));
  Object.assign(process.env, simulated);
  try {
    check();
  } finally {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = value;
      }
    }
  }
}

test('electron-builder never decides to publish, however the arguments are written', () => {
  inTaggedCiBuild(() => {
    // Left alone, electron-builder publishes a tagged CI build, and a "--"
    // separator hides a later --publish never from it.
    assert.equal(publishDecision(parseAsElectronBuilderCli(['--mac'])).publishes, true);
    assert.equal(
      publishDecision(parseAsElectronBuilderCli(['--mac', '--', '--publish', 'never'])).publishes,
      true,
    );

    for (const args of [
      [],
      ['--mac', '--arm64', '--x64'],
      ['--mac', '--arm64', '--x64', '--'],
      ['--linux', '--publish', 'never'],
      ['--publish=never', '--win'],
      ['-p', 'never', '--dir'],
      ['--mac', '-c.directories.output=elsewhere', '-c.mac.target=zip'],
    ]) {
      assert.deepEqual(
        publishDecision(buildOptions(args)),
        { policy: 'never', publishes: false },
        `arguments: ${args.join(' ')}`,
      );
    }
  });
});

test('passes the caller arguments to the build', () => {
  const options = buildOptions(['--mac', 'zip', '--arm64', '-c.directories.output=elsewhere']);

  assert.deepEqual(options.mac, ['zip']);
  assert.equal(options.arm64, true);
  assert.deepEqual(options.config, { directories: { output: 'elsewhere' } });
});

test('refuses arguments that are not build options or that ask to publish', async () => {
  for (const [args, reason] of [
    [['--publish', 'always'], /must not publish/],
    [['--publish=onTag'], /must not publish/],
    [['-p', 'onTagOrDraft'], /must not publish/],
    [['--mac', '--', '--publish', 'always'], /Unexpected arguments: --publish always/],
    [['publish', '--files', 'dist/latest-mac.yml'], /Unknown arguments/],
    [['--no-such-option'], /Unknown argument/],
  ] as Array<[string[], RegExp]>) {
    const packaging = await runPackaging(args, async () => []);

    assert.equal(packaging.exitCode, 2, args.join(' '));
    assert.deepEqual(packaging.builds, [], args.join(' '));
    assert.match(packaging.errors[0] ?? '', reason);
  }
});

test('stamps the macOS manifest in whichever directory the build wrote it', async () => {
  await withTemporaryDirectory(async (directory) => {
    const outputDirectory = join(directory, 'review-output');
    const packaging = await runPackaging(
      ['--mac', `-c.directories.output=${outputDirectory}`],
      async () => [await writeMacBuild(outputDirectory)],
    );

    assert.equal(packaging.exitCode, 0);
    assert.equal(packaging.builds[0]?.publish, 'never');
    assert.match(
      await readFile(join(outputDirectory, 'latest-mac.yml'), 'utf8'),
      /\nminimumSystemVersion: 22\.0\.0\n$/,
    );
  });
});

test('fails the run when a macOS manifest cannot be given a floor', async () => {
  await withTemporaryDirectory(async (directory) => {
    const packaging = await runPackaging(['--mac'], async () => [
      await writeMacBuild(directory, '13.5'),
    ]);

    assert.equal(packaging.exitCode, 1);
    assert.match(packaging.errors[0] ?? '', /has no minimum OS version/);
    assert.doesNotMatch(
      await readFile(join(directory, 'latest-mac.yml'), 'utf8'),
      /minimumSystemVersion/,
    );
  });
});

test('reports a failed build and leaves its manifests alone', async () => {
  await withTemporaryDirectory(async (directory) => {
    const packaging = await runPackaging(['--mac'], async () => {
      await writeMacBuild(directory);
      throw new Error('signing failed');
    });

    assert.equal(packaging.exitCode, 1);
    assert.match(packaging.errors[0] ?? '', /signing failed/);
    assert.doesNotMatch(
      await readFile(join(directory, 'latest-mac.yml'), 'utf8'),
      /minimumSystemVersion/,
    );
  });
});

test('tracks the macOS manifests electron-builder announces, whatever the files are called', async () => {
  const { Packager, Platform } = require('electron-builder');
  const { normalizeOptions } = require('electron-builder/out/builder');

  await withTemporaryDirectory(async (directory) => {
    const packager = new Packager(normalizeOptions(buildOptions(['--mac'])));
    const manifestPaths = trackMacUpdateManifests(packager);
    const manifestPath = await writeMacBuild(directory);
    const mac = { platform: Platform.MAC };

    // The announcements a macOS zip build makes, then ones for other platforms.
    await packager.emitArtifactCreated({
      file: join(directory, 'Toph Preview-0.2.0-mac-arm64.zip'),
      safeArtifactName: 'Toph-Preview-0.2.0-mac-arm64.zip',
      target: { name: 'zip' },
      arch: 3,
      packager: mac,
    });
    await packager.emitArtifactCreated({
      file: manifestPath,
      fileContent: Buffer.from(''),
      target: null,
      arch: null,
      packager: mac,
    });
    await packager.emitArtifactCreated({
      file: join(directory, 'latest-linux.yml'),
      fileContent: Buffer.from(''),
      target: null,
      arch: null,
      packager: { platform: Platform.LINUX },
    });
    await packager.emitArtifactCreated({
      file: join(directory, 'latest.yml'),
      fileContent: Buffer.from(''),
      target: null,
      arch: null,
      packager: { platform: Platform.WINDOWS },
    });

    assert.deepEqual([...manifestPaths], [manifestPath]);

    const packaging = await runPackaging(['--mac'], async () => [...manifestPaths]);

    assert.equal(packaging.exitCode, 0);
    assert.match(await readFile(manifestPath, 'utf8'), /\nminimumSystemVersion: 22\.0\.0\n$/);
  });
});
