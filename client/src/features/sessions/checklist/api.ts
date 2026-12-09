import type { QueryClient, UseQueryResult } from '@tanstack/react-query';
import { useQuery } from '@tanstack/react-query';

import type { TaskView } from '@shared/validation/Board';
import type {
  ChecklistItem,
  ChecklistLinePush,
  SessionChecklist,
} from '@shared/validation/SessionChecklist';

import { inBackground } from '@/lib/background';

import type { ApiError } from '../../library/api/http';
import { useRequest } from '../../library/api/http';
import { sessionKeys } from '../api/cache';

export const checklistKeys = {
  all: [...sessionKeys.all, 'checklist'] as const,
  session: (id: string) => [...sessionKeys.all, 'checklist', id] as const,
};

export const useChecklist = (sessionId: string): UseQueryResult<SessionChecklist, ApiError> => {
  const request = useRequest();
  return useQuery({
    queryKey: checklistKeys.session(sessionId),
    queryFn: async () => request('GET', `/sessions/${sessionId}/checklist`),
  });
};

const withTask = (item: ChecklistItem, task: TaskView): ChecklistItem => ({
  ...item,
  title: task.title,
  status: task.status,
  statusChangedAt: task.statusChangedAt,
  dependsOn: task.dependsOn,
  assignedAgentName: task.assignedAgent === null ? null : task.assignedAgent.name,
  blockedBy: task.blockedBy,
});

const checklistQueries = (client: QueryClient): ReadonlyArray<ReadonlyArray<unknown>> =>
  client
    .getQueryCache()
    .findAll({ queryKey: checklistKeys.all })
    .map((query) => query.queryKey);

export const applyChecklistTask = (client: QueryClient, task: TaskView): void => {
  for (const queryKey of checklistQueries(client)) {
    const held = client.getQueryData<SessionChecklist>(queryKey);
    const item = held?.items.find((candidate) => candidate.id === task.id);
    if (held === undefined || item === undefined) {
      inBackground(client.invalidateQueries({ queryKey }));
      continue;
    }
    const changed = withTask(item, task);
    client.setQueryData<SessionChecklist>(queryKey, {
      items: held.items.map((candidate) => (candidate.id === task.id ? changed : candidate)),
    });
    if (item.status !== task.status || item.blockedBy !== task.blockedBy) {
      inBackground(client.invalidateQueries({ queryKey }));
    }
  }
};

export const applyChecklistLine = (client: QueryClient, push: ChecklistLinePush): void => {
  for (const queryKey of checklistQueries(client)) {
    const held = client.getQueryData<SessionChecklist>(queryKey);
    if (held === undefined) continue;
    client.setQueryData<SessionChecklist>(queryKey, {
      items: held.items.map((item) =>
        item.id === push.taskId ? { ...item, line: push.line } : item,
      ),
    });
  }
};
