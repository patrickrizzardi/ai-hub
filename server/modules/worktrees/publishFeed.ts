import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { Op } from 'sequelize';
import Worktree from '../../database/models/Worktree';
import { onTableWritten } from '../../database/tableWrites';
import { liveWorktreeStatuses } from '../../../shared/validation/Worktree';
import { keepWatching, oneAtATime, watchFolder } from '../eventWork';
import { publishRowUpdated } from '../library';
import { publishView } from './ownerPublish';
import { repoPath } from './paths';

const LIVE_STATUSES = [...liveWorktreeStatuses];

interface ProjectFeed {
  stopRefsWatch: () => void;
  stopHeadsWatch: (() => void) | null;
  sentViews: Map<number, string>;
}

const feeds = new Map<number, ProjectFeed>();
let running = false;

const logFailure =
  (what: string) =>
  (error: unknown): void => {
    console.error(`${what} failed`, error);
  };

const isHeadFile = (name: string): boolean => name === 'HEAD' || name.endsWith('/HEAD');

const refreshOnChange = (projectId: number) => (): void => {
  refreshProject(projectId).catch(
    logFailure(`Reading the publish standing of project ${projectId}`),
  );
};

const armProject = (projectId: number): ProjectFeed => ({
  sentViews: new Map(),
  stopHeadsWatch: null,
  stopRefsWatch: keepWatching(
    `Worktree publish (project ${projectId} refs)`,
    watchFolder(join(repoPath(projectId), 'refs'), { recursive: true }),
    refreshOnChange(projectId),
  ),
});

const armHeadsWatch = (projectId: number, feed: ProjectFeed): void => {
  const headsDir = join(repoPath(projectId), 'worktrees');
  if (feed.stopHeadsWatch !== null || !existsSync(headsDir)) return;
  feed.stopHeadsWatch = keepWatching(
    `Worktree publish (project ${projectId} heads)`,
    watchFolder(headsDir, { recursive: true, onlyNamed: isHeadFile }),
    refreshOnChange(projectId),
  );
};

const disarmProject = (projectId: number): void => {
  const feed = feeds.get(projectId);
  feed?.stopRefsWatch();
  feed?.stopHeadsWatch?.();
  feeds.delete(projectId);
};

const sendIfChanged = async (feed: ProjectFeed, row: Worktree): Promise<void> => {
  if (!existsSync(row.path)) {
    feed.sentViews.delete(row.id);
    return;
  }
  const view = await publishView(row).catch((error: unknown) => {
    console.error(`Reading the publish standing of worktree ${row.id} failed`, error);
    return null;
  });
  if (view === null) return;
  const key = JSON.stringify(view);
  if (feed.sentViews.get(row.id) === key) return;
  feed.sentViews.set(row.id, key);
  publishRowUpdated(row.userId, { type: 'rowUpdated', kind: 'worktreePublish', row: view });
};

const refreshProject = oneAtATime(async (projectId: number): Promise<void> => {
  if (!running) return;
  const rows = await Worktree.findAll({
    where: { projectId, kind: 'owner', status: { [Op.in]: LIVE_STATUSES } },
  });
  if (rows.length === 0) {
    disarmProject(projectId);
    return;
  }
  const feed = feeds.get(projectId) ?? armProject(projectId);
  feeds.set(projectId, feed);
  armHeadsWatch(projectId, feed);
  const listed = new Set(rows.map((row) => row.id));
  for (const id of feed.sentViews.keys()) {
    if (!listed.has(id)) feed.sentViews.delete(id);
  }
  await Promise.all(rows.map(async (row) => sendIfChanged(feed, row)));
});

const refreshAllProjects = async (): Promise<void> => {
  const rows = await Worktree.findAll({
    attributes: ['projectId'],
    where: { kind: 'owner', status: { [Op.in]: LIVE_STATUSES } },
  });
  const projectIds = new Set([...feeds.keys(), ...rows.map((row) => row.projectId)]);
  await Promise.all([...projectIds].map(async (projectId) => refreshProject(projectId)));
};

export const startPublishFeed = (): (() => void) => {
  const refreshAll = (): void => {
    refreshAllProjects().catch(logFailure('Reading the publish standing of the owner worktrees'));
  };
  running = true;
  const stopListening = onTableWritten(['worktrees', 'projects'], refreshAll);
  refreshAll();
  return () => {
    running = false;
    stopListening();
    for (const projectId of [...feeds.keys()]) disarmProject(projectId);
  };
};
