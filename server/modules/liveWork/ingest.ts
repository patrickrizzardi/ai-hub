import { lstat, realpath, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { readInside } from '../git/repoGitInspect';
import type { ToolObserver } from '../claude/toolEvents';
import { firstChangedLine } from './firstChangedLine';
import { noteWriteLanded, notePresence } from './liveWork';
import { worktreeOfSession } from './sessionWorktree';
import type { SessionWorktree } from './sessionWorktree';
import { insideWorktree, isPresenceTool, isWriteTool, presenceTargetOf } from './toolPresence';
import type { PresenceTarget } from './toolPresence';

/*
 * Turns an agent's tool calls into presence and write signals (LiveWork.ts). The claude tool tracker
 * hands each call of a session's main conversation to the observer made here, when the call's input
 * is whole (before the tool runs) and again when its result arrives. Every call asks first whether
 * its tool can be presence at all, with no lookup; only Read, NotebookRead, Edit, MultiEdit, Write,
 * NotebookEdit, Grep and Glob go on to read the session's worktree (sessionWorktree.ts).
 *
 * A path outside the session's worktree is ignored, lexically and again through symlinks for what
 * is read from disk. Shell reads and writes are not seen here: the poll finds the writes.
 */

// the most of a file read to find the line a write changes; a larger one gets no line
const LINE_READ_CAP = 1024 * 1024;

// Whether the target, with symlinks followed, is a regular file inside the worktree.
const isSingleFileInside = async (target: PresenceTarget, root: string): Promise<boolean> => {
  const real = await realpath(target.absolutePath).catch(() => null);
  if (real === null || insideWorktree(root, real) === null) return false;
  return (await stat(real).catch(() => null))?.isFile() === true;
};

/*
 * The file's text before the call: the string, null when the file does not exist, and undefined when
 * it cannot be read (not a regular file, over the cap, or reached through a symlink out of the
 * worktree). Time and memory O(LINE_READ_CAP).
 */
const textBefore = async (
  worktree: SessionWorktree,
  relativePath: string,
): Promise<string | null | undefined> => {
  const exists = await lstat(join(worktree.root, relativePath)).then(
    () => true,
    () => false,
  );
  if (!exists) return null;
  const bytes = await readInside(worktree.root, worktree.root, relativePath, LINE_READ_CAP + 1);
  if (bytes === null || bytes.length > LINE_READ_CAP) return undefined;
  return bytes.toString('utf8');
};

/*
 * Records the call as presence, and answers the worktree's id when the call is a write tool in a
 * worktree of a project (so its result can trigger a check), else null. Never throws.
 */
const noteCall = async (
  sessionId: string,
  name: string,
  input: unknown,
): Promise<{ projectId: number; worktreeId: number } | null> => {
  const now = Date.now();
  const worktree = await worktreeOfSession(sessionId, now);
  if (worktree === null) return null;
  const written = isWriteTool(name)
    ? { projectId: worktree.projectId, worktreeId: worktree.worktreeId }
    : null;
  const target = presenceTargetOf(name, input, worktree.root);
  if (target === null) return written;
  const path = insideWorktree(worktree.root, target.absolutePath);
  if (path === null) return null;
  if (target.mustBeSingleFile && !(await isSingleFileInside(target, worktree.root))) return written;
  let line: number | null = null;
  if (target.kind === 'editing') {
    const text = await textBefore(worktree, path);
    line = text === undefined ? null : firstChangedLine(name, input, text);
  }
  notePresence(worktree.projectId, {
    worktreeId: worktree.worktreeId,
    sessionId,
    agentName: worktree.agentName,
    path,
    kind: target.kind,
    line,
    at: new Date(now).toISOString(),
  });
  return written;
};

/*
 * The observer for one session's turn (claude/toolEvents.ts createToolTracker). Its calls are
 * fire-and-forget: a failure is logged and never reaches the turn.
 */
export const toolObserverFor = (sessionId: string): ToolObserver => {
  const writes = new Map<string, Promise<{ projectId: number; worktreeId: number } | null>>();
  return {
    call: (name, id, input) => {
      if (!isPresenceTool(name)) return;
      const noted = noteCall(sessionId, name, input).catch((error: unknown) => {
        console.error(`Noting presence for session ${sessionId} failed`, error);
        return null;
      });
      if (isWriteTool(name)) writes.set(id, noted);
    },
    result: (id) => {
      const noted = writes.get(id);
      if (noted === undefined) return;
      writes.delete(id);
      noted
        .then((worktree) => {
          if (worktree !== null) noteWriteLanded(worktree.projectId, worktree.worktreeId);
        })
        .catch(() => undefined);
    },
  };
};
