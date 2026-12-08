import { realpath } from 'node:fs/promises';
import { Op } from 'sequelize';
import Agent from '../../database/models/Agent';
import Session from '../../database/models/Session';
import Worktree from '../../database/models/Worktree';
import { liveWorktreeStatuses } from '../../../shared/validation/Worktree';

/*
 * The worktree a session works in and the agent's name, for presence (LiveWork.ts). Every tool call
 * of every session asks, so an answer is kept: for POSITIVE_TTL_MS when the session has a live
 * worktree (it keeps one for its life), and for the shorter NEGATIVE_TTL_MS when it has none, so a
 * worktree made mid-session shows presence within seconds. A call costs two small reads when it
 * misses the cache and nothing when it hits. Process memory, bounded by the live sessions.
 */

const POSITIVE_TTL_MS = 30_000;
const NEGATIVE_TTL_MS = 3_000;

export interface SessionWorktree {
  worktreeId: number;
  projectId: number;
  // the worktree's real path: what a presence path is confined to
  root: string;
  agentName: string;
}

const cache = new Map<string, { at: number; found: SessionWorktree | null }>();

const read = async (sessionId: string): Promise<SessionWorktree | null> => {
  const worktree = await Worktree.findOne({
    where: { sessionId, status: { [Op.in]: [...liveWorktreeStatuses] }, removalReason: null },
  });
  if (worktree === null) return null;
  const session = await Session.findByPk(sessionId, { attributes: ['agentId'] });
  const agent =
    session?.agentId === null || session === null
      ? null
      : await Agent.findByPk(session.agentId, { attributes: ['name'] });
  if (agent === null) return null;
  const root = await realpath(worktree.path).catch(() => null);
  if (root === null) return null;
  return { worktreeId: worktree.id, projectId: worktree.projectId, root, agentName: agent.name };
};

// The live worktree of the session and its agent's name; null when the session has none (or its
// agent is gone, so there is no name to show).
export const worktreeOfSession = async (
  sessionId: string,
  now: number,
): Promise<SessionWorktree | null> => {
  const cached = cache.get(sessionId);
  if (cached !== undefined) {
    const ttl = cached.found === null ? NEGATIVE_TTL_MS : POSITIVE_TTL_MS;
    if (now - cached.at < ttl) return cached.found;
  }
  const found = await read(sessionId);
  cache.set(sessionId, { at: now, found });
  return found;
};

// For tests: forget what was read.
export const forgetSessionWorktrees = (): void => {
  cache.clear();
};
