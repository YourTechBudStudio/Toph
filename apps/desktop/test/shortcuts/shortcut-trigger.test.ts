import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { connect } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';

import {
  openShortcutTriggerChannel,
  shellQuote,
  type ShortcutTriggerChannel,
} from '../../src/main/managers/shortcut-trigger.linux.ts';

const execFileAsync = promisify(execFile);
const toggleFlag = '--toggle-capture';
const ruleSwitcherFlag = '--rule-switcher';
// The channel is the Linux GNOME fallback's transport and its script needs a POSIX shell.
const linuxOnly = { skip: process.platform !== 'linux' };

async function waitFor(condition: () => boolean, timeoutMs = 2_000) {
  const deadline = Date.now() + timeoutMs;
  while (!condition()) {
    if (Date.now() > deadline) {
      throw new Error('Timed out waiting for the shortcut trigger.');
    }

    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

function sendLine(socketPath: string, line: string) {
  return new Promise<void>((resolve, reject) => {
    const connection = connect(socketPath, () => {
      connection.end(`${line}\n`);
    });
    connection.on('error', reject);
    connection.on('close', () => resolve());
  });
}

/**
 * A channel in a throwaway directory. Its launcher is a script that records the
 * flags it was started with, standing in for "start Toph".
 */
async function createTriggerFixture() {
  const directory = await mkdtemp(join(tmpdir(), 'toph-trigger-'));
  const socketPath = join(directory, 'trigger.sock');
  const scriptPath = join(directory, 'data', 'shortcut-trigger.sh');
  const launcherPath = join(directory, "toph's launcher.sh");
  const launchLogPath = join(directory, 'launches.log');
  const toolsDirectory = join(directory, 'tools');
  const triggers: string[] = [];
  let channel: ShortcutTriggerChannel | null = null;

  await writeFile(launcherPath, `printf '%s\\n' "$*" >> ${shellQuote(launchLogPath)}\n`);

  return {
    socketPath,
    scriptPath,
    triggers,
    /** A PATH that offers only the named tools, to exercise the script's client fallbacks. */
    async pathWithOnly(tools: string[]) {
      await mkdir(toolsDirectory, { recursive: true });
      for (const tool of tools) {
        const { stdout } = await execFileAsync('/bin/sh', ['-c', `command -v ${tool}`]);
        await symlink(stdout.trim(), join(toolsDirectory, tool));
      }

      return toolsDirectory;
    },
    async open() {
      channel = await openShortcutTriggerChannel({
        socketPath,
        scriptPath,
        flags: [toggleFlag, ruleSwitcherFlag],
        launcherCommand: `sh ${shellQuote(launcherPath)} --no-sandbox`,
        onTrigger: (flag) => {
          triggers.push(flag);
        },
      });
      return channel;
    },
    /** Runs the shortcut's command the way the desktop environment would. */
    async press(flag: string, env: NodeJS.ProcessEnv = process.env) {
      assert.ok(channel, 'open the channel before pressing a shortcut');
      await execFileAsync('/bin/sh', ['-c', channel.commandFor(flag)], { env });
    },
    async launches() {
      return existsSync(launchLogPath)
        ? (await readFile(launchLogPath, 'utf8')).trim().split('\n')
        : [];
    },
    async dispose() {
      channel?.close();
      await rm(directory, { recursive: true, force: true });
    },
  };
}

/** Binds a socket and exits without removing it, as a crashed Toph would. */
async function leaveStaleSocket(socketPath: string) {
  await execFileAsync('python3', [
    '-c',
    'import socket, sys; socket.socket(socket.AF_UNIX).bind(sys.argv[1])',
    socketPath,
  ]);
}

test('a shortcut press reaches the running app without starting Toph', linuxOnly, async () => {
  const fixture = await createTriggerFixture();

  try {
    await fixture.open();

    await fixture.press(toggleFlag);
    await fixture.press(ruleSwitcherFlag);
    await waitFor(() => fixture.triggers.length === 2);

    assert.deepEqual(fixture.triggers, [toggleFlag, ruleSwitcherFlag]);
    assert.deepEqual(await fixture.launches(), []);
  } finally {
    await fixture.dispose();
  }
});

test('a shortcut press is delivered with python3 when perl is missing', linuxOnly, async () => {
  const fixture = await createTriggerFixture();

  try {
    await fixture.open();

    await fixture.press(toggleFlag, { PATH: await fixture.pathWithOnly(['sh', 'python3']) });
    await waitFor(() => fixture.triggers.length === 1);

    assert.deepEqual(await fixture.launches(), []);
  } finally {
    await fixture.dispose();
  }
});

test('a shortcut press starts Toph when the app is not running', linuxOnly, async () => {
  const fixture = await createTriggerFixture();

  try {
    const channel = await fixture.open();
    channel.close();
    await waitFor(() => !existsSync(fixture.socketPath));

    await fixture.press(toggleFlag);

    assert.deepEqual(fixture.triggers, []);
    assert.deepEqual(await fixture.launches(), [`--no-sandbox ${toggleFlag}`]);
  } finally {
    await fixture.dispose();
  }
});

test(
  'a shortcut press starts Toph when a crashed run left its socket behind',
  linuxOnly,
  async () => {
    const fixture = await createTriggerFixture();

    try {
      const channel = await fixture.open();
      channel.close();
      await waitFor(() => !existsSync(fixture.socketPath));
      await leaveStaleSocket(fixture.socketPath);

      await fixture.press(toggleFlag);

      assert.deepEqual(fixture.triggers, []);
      assert.deepEqual(await fixture.launches(), [`--no-sandbox ${toggleFlag}`]);
    } finally {
      await fixture.dispose();
    }
  },
);

test('the channel reopens over a socket left behind by a crashed run', linuxOnly, async () => {
  const fixture = await createTriggerFixture();

  try {
    await leaveStaleSocket(fixture.socketPath);

    await fixture.open();
    await fixture.press(toggleFlag);
    await waitFor(() => fixture.triggers.length === 1);

    assert.deepEqual(await fixture.launches(), []);
  } finally {
    await fixture.dispose();
  }
});

test('the channel drops anything that is not one of its flags', linuxOnly, async () => {
  const fixture = await createTriggerFixture();

  try {
    await fixture.open();

    await sendLine(fixture.socketPath, '--quit');
    await sendLine(fixture.socketPath, `${toggleFlag} --extra`);
    await sendLine(fixture.socketPath, 'x'.repeat(4_096));
    await assert.rejects(execFileAsync('sh', [fixture.scriptPath, '--quit']), { code: 64 });
    await fixture.press(toggleFlag);
    await waitFor(() => fixture.triggers.length === 1);

    assert.deepEqual(fixture.triggers, [toggleFlag]);
    assert.deepEqual(await fixture.launches(), []);
  } finally {
    await fixture.dispose();
  }
});
