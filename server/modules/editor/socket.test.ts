import { afterAll, beforeAll, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import type { Server } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { connectPinned, EditorSocketRefused } from './socket';

/*
 * The pinned connect to an editor's socket (socket.ts), against real files in a scratch folder.
 * The boundary between an editor's sandbox and the hub.
 */

let dir = '';
let server: Server;
let real = '';
let other = '';

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'editor-socket-'));
  real = join(dir, 'editor.sock');
  other = join(dir, 'daemon.sock');
  server = createServer((socket) => {
    socket.end('editor');
  });
  await new Promise<void>((ready) => server.listen(real, ready));
  symlinkSync(real, join(dir, 'planted.sock'));
  writeFileSync(join(dir, 'file.sock'), '');
  mkdirSync(join(dir, 'folder.sock'));
  symlinkSync(other, join(dir, 'dangling.sock'));
});

afterAll(async () => {
  await new Promise((closed) => server.close(closed));
  rmSync(dir, { recursive: true, force: true });
});

test.each([
  ['a symlink to a real socket', 'planted.sock', 'not a socket (it is a symlink)'],
  ['a symlink to a socket not there yet', 'dangling.sock', 'not a socket (it is a symlink)'],
  ['a regular file', 'file.sock', 'not a socket'],
  ['a folder', 'folder.sock', 'not a socket'],
])(
  "High: %s is refused before any connect (bug: a connect that follows a symlink planted in place of the editor's socket, which reached the services daemon in the spike, or one that takes anything but a socket)",
  (_, name, says) => {
    let thrown: unknown = null;
    try {
      connectPinned(join(dir, name)).destroy();
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(EditorSocketRefused);
    expect((thrown as Error).message).toEndWith(says);
  },
);

test('High: the real socket connects and carries bytes', async () => {
  const socket = connectPinned(real);
  const answer = await new Promise<string>((resolve, reject) => {
    let text = '';
    socket.setEncoding('utf8');
    socket.on('data', (chunk: string) => (text += chunk));
    socket.on('end', () => {
      resolve(text);
    });
    socket.on('error', reject);
  });
  expect(answer).toBe('editor');
});
