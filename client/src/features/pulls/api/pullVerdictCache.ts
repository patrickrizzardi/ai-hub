import type { QueryClient } from '@tanstack/react-query';

import type { ProjectPulls, PullVerdictPush } from '@shared/validation/PullList';

import { inBackground } from '@/lib/background';

import { doorVerdictKeys } from './queries';
import { pullListKeys } from './pullListQueries';

/**
 * A verdict the hub stored and pushed (a `pullVerdict` rowUpdated) goes into the pull list's row
 * when the list holds that pull request at that head. A list that holds another head, or no such
 * pull request, is a list the push cannot patch (the row's title, state and head are GitHub's):
 * it is read again. A verdict older than the one the row already holds for that head changes
 * nothing. The pull request's stored verdicts, when its proof page holds them, are read again too.
 */
export const applyPullVerdict = (client: QueryClient, push: PullVerdictPush): void => {
  const listKey = pullListKeys.ofProject(push.projectId);
  const held = client.getQueryData<ProjectPulls>(listKey);
  if (held !== undefined) {
    const row = held.pulls.find((pull) => pull.number === push.prNumber);
    if (row === undefined || row.headSha !== push.verdict.headSha) {
      inBackground(client.invalidateQueries({ queryKey: listKey }));
    } else if (
      row.verdict?.headSha !== push.verdict.headSha ||
      row.verdict.computedAt <= push.verdict.computedAt
    ) {
      client.setQueryData<ProjectPulls>(listKey, {
        ...held,
        pulls: held.pulls.map((pull) =>
          pull.number === push.prNumber ? { ...pull, verdict: push.verdict } : pull,
        ),
      });
    }
  }
  inBackground(
    client.invalidateQueries({ queryKey: doorVerdictKeys.ofPull(push.projectId, push.prNumber) }),
  );
};
