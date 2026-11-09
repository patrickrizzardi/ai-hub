import type { ChildProcess } from 'node:child_process';
import { ToolchainsError } from './errors';

// cspell:words unsquashfs

/*
 * What the archive unpackers share (unpack.ts for tar and xz, appimage.ts for unsquashfs): watching
 * a child process, quoting its words, and the refusal an archive earns. A full volume is
 * ToolchainsError noDiskSpace (errors.ts), recognised in a child's stderr by NO_SPACE.
 */

// what of a child's error output is kept, enough for the five lines a refusal quotes
export const MAX_STDERR = 16 * 1024;

export const NO_SPACE = /No space left on device/i;

// The first five lines of what a child said, one line.
export const firstLines = (text: string): string => text.trim().split('\n').slice(0, 5).join('; ');

// ToolchainsError archiveRefused: "<label>'s archive <url> was refused: <why>".
export const archiveRefused = (label: string, url: string, why: string): ToolchainsError =>
  new ToolchainsError(
    `${label}'s archive ${url} was refused: ${why}`,
    'conflict',
    'archiveRefused',
  );

// The same for a program that refused it: "... was refused by tar: <said>".
export const refusedBy = (label: string, url: string, by: string, said: string): ToolchainsError =>
  new ToolchainsError(
    `${label}'s archive ${url} was refused by ${by}: ${said}`,
    'conflict',
    'archiveRefused',
  );

// What a child said on stderr (or why it could not start), and its exit code once it has closed.
export interface Watched {
  said: { text: string };
  exited: Promise<number | null>;
}

export const watch = (child: ChildProcess): Watched => {
  const said = { text: '' };
  const exited = new Promise<number | null>((resolve) => {
    child.once('close', resolve);
  });
  // a child that could not start (or was aborted) says why here; one with no 'error' listener
  // would throw
  child.once('error', (error) => {
    said.text += error.message;
  });
  child.stderr?.setEncoding('utf8');
  child.stderr?.on('data', (chunk: string) => {
    if (said.text.length < MAX_STDERR) said.text += chunk;
  });
  return { said, exited };
};
