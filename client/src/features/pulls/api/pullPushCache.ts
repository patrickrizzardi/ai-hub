import type { QueryClient } from '@tanstack/react-query';

import { inBackground } from '@/lib/background';
import type { ProjectPulls, PullPush, PullRow } from '@shared/validation/PullList';
import type { SessionPulls } from '@shared/validation/SessionPulls';

import { pullListKeys } from './pullListQueries';
import { sessionPullsKeyPrefix } from './sessionPullsQueries';

const swappedRow = (held: PullRow, push: PullPush): PullRow => ({
  ...push.pull,
  verdict:
    held.verdict === null
      ? null
      : { ...held.verdict, onOlderHead: held.verdict.headSha !== push.pull.headSha },
  driveCount: held.driveCount,
  ruleSync: held.ruleSync,
});

const newerOf = (held: string | null, pushed: string): string =>
  held === null || held < pushed ? pushed : held;

export const applyPullPush = (client: QueryClient, push: PullPush): void => {
  const listKey = pullListKeys.ofProject(push.projectId);
  const heldList = client.getQueryData<ProjectPulls>(listKey);
  if (heldList !== undefined) {
    if (heldList.pulls.some((pull) => pull.number === push.pull.number)) {
      client.setQueryData<ProjectPulls>(listKey, {
        ...heldList,
        syncedAt: newerOf(heldList.syncedAt, push.pull.syncedAt),
        pulls: heldList.pulls.map((pull) =>
          pull.number === push.pull.number ? swappedRow(pull, push) : pull,
        ),
      });
    } else {
      inBackground(client.invalidateQueries({ queryKey: listKey }));
    }
  }
  for (const [sessionKey, held] of client.getQueriesData<SessionPulls>({
    queryKey: sessionPullsKeyPrefix,
  })) {
    if (held === undefined) {
      continue;
    }
    const isPush = (pull: SessionPulls['pulls'][number]): boolean =>
      pull.projectId === push.projectId && pull.number === push.pull.number;
    if (held.pulls.some(isPush)) {
      client.setQueryData<SessionPulls>(sessionKey, {
        ...held,
        projects: held.projects.map((project) =>
          project.projectId === push.projectId
            ? { ...project, syncedAt: newerOf(project.syncedAt, push.pull.syncedAt) }
            : project,
        ),
        pulls: held.pulls.map((pull) =>
          isPush(pull) ? { ...pull, ...swappedRow(pull, push) } : pull,
        ),
      });
    } else if (push.pull.state === 'open') {
      inBackground(client.invalidateQueries({ queryKey: sessionKey }));
    }
  }
};
