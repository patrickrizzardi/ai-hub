import type { MutationState, QueryClient, UseMutationResult } from '@tanstack/react-query';
import {
  MutationObserver,
  useMutation,
  useMutationState,
  useQueryClient,
} from '@tanstack/react-query';
import type { ProjectInput } from '@shared/validation/Project';

import { putGroupProjects } from '@/features/org/api/queries';
import { describeFailure } from '@/lib/failure';

import { applyBulkSaved, swapProject } from '../library/api/cache';
import type { ApiError, Request } from '../library/api/http';
import { useRequest } from '../library/api/http';
import type { Agent, Project } from '../library/api/types';

/*
 * Creating a project, and attaching it to the agents and org groups ticked for it. The attach is a
 * second step (PUT /agents/bulk for the agents, PUT /org/groups/projects for the groups) started by
 * the create itself once the hub has stored the project, so it runs
 * and its outcome is kept whatever happens to the dialog or the page meanwhile: the dialog
 * closing, the user opening another page, or another project created before this attach answers.
 * Each attach is a mutation in the query client's mutation cache, keyed by its project, and the
 * page reads a project's latest one when that project is shown.
 */

/** A new project's body, and the agents and org groups to attach it to (possibly none). */
export interface NewProject {
  readonly body: ProjectInput;
  readonly agentIds: ReadonlyArray<number>;
  readonly groupIds: ReadonlyArray<number>;
}

/** One project's attach: the project, the agents it is added to and the groups it is linked to. */
export interface ProjectAttach {
  readonly projectId: number;
  readonly agentIds: ReadonlyArray<number>;
  readonly groupIds: ReadonlyArray<number>;
}

/** Where a project's attach stands, for the strip under its header; null once it worked or was dismissed. */
export type AttachOutcome =
  | {
      readonly state: 'attaching';
      readonly agentIds: ReadonlyArray<number>;
      readonly groupIds: ReadonlyArray<number>;
    }
  | {
      readonly state: 'refused';
      readonly agentIds: ReadonlyArray<number>;
      readonly groupIds: ReadonlyArray<number>;
      /** The hub's refusal, or what a failure without one means (`describeFailure`). */
      readonly reason: string;
    };

const attachKey = ['projects', 'attach'] as const;

/** An attach that did not finish: the reason, and the agents and groups it did not reach. */
class AttachRefused extends Error {
  constructor(
    reason: string,
    readonly agentIds: ReadonlyArray<number>,
    readonly groupIds: ReadonlyArray<number>,
  ) {
    super(reason);
  }
}

type AttachState = MutationState<undefined, Error, ProjectAttach>;

/** Whether a cached mutation is an attach of `projectId`. */
const attaches =
  (projectId: number) =>
  (mutation: { readonly state: { readonly variables: unknown } }): boolean =>
    (mutation.state.variables as ProjectAttach | undefined)?.projectId === projectId;

/** Forgets every attach of `projectId`, its refusal included. */
const dismissAttach = (client: QueryClient, projectId: number): void => {
  const cache = client.getMutationCache();
  for (const mutation of cache.findAll({
    mutationKey: attachKey,
    predicate: attaches(projectId),
  })) {
    cache.remove(mutation);
  }
};

/**
 * Sends one project's attach. The mutation belongs to the query client, not to a component, so it
 * runs to its end and keeps its outcome after whatever started it is gone; an earlier attach of the
 * same project is forgotten, so the strip shows only this one.
 */
const startAttach = (client: QueryClient, request: Request, attach: ProjectAttach): void => {
  dismissAttach(client, attach.projectId);
  const observer = new MutationObserver<undefined, Error, ProjectAttach>(client, {
    mutationKey: attachKey,
    // Both writes only add a link, so sending them again after one of them failed is safe: that is
    // what Try again does. Each answer is swapped into the caches as it arrives. The two writes are
    // independent, so a failure of one does not stop the other; what is left over is on the error.
    mutationFn: async ({ projectId, agentIds, groupIds }): Promise<undefined> => {
      const refusals: Array<unknown> = [];
      let leftAgentIds: ReadonlyArray<number> = [];
      let leftGroupIds: ReadonlyArray<number> = [];
      if (agentIds.length > 0) {
        try {
          const { agents } = await request<{ agents: Array<Agent> }>('PUT', '/agents/bulk', {
            agentIds: [...agentIds],
            changes: { projects: { add: [projectId], remove: [] } },
          });
          await applyBulkSaved(client, agents);
        } catch (error) {
          refusals.push(error);
          leftAgentIds = agentIds;
        }
      }
      if (groupIds.length > 0) {
        try {
          await putGroupProjects(client, request, { groupIds, add: [projectId], remove: [] });
        } catch (error) {
          refusals.push(error);
          leftGroupIds = groupIds;
        }
      }
      if (refusals.length > 0) {
        throw new AttachRefused(describeFailure(refusals[0]).message, leftAgentIds, leftGroupIds);
      }
      return undefined;
    },
    // a refusal stays on its project until it is retried or dismissed, however long nobody looks
    gcTime: Number.POSITIVE_INFINITY,
  });
  // the refusal is read from the mutation's state (`useProjectAttach`), not from this promise
  observer.mutate(attach).catch(() => undefined);
};

/**
 * Creates a project (`ProjectInputSchema`), then attaches it to the agents ticked. A local project
 * answers 'ready'; a GitHub one answers 'cloning' at once and its finished row ('ready', or 'failed'
 * with `failure`) arrives later as a "row updated" push, which may land before this answer does
 * (`swapProject` keeps the later row). The attach starts here, in the mutation's own `onSuccess`,
 * which runs whether or not the dialog that called `mutate` is still listening.
 */
export const useCreateProject = (): UseMutationResult<Project, ApiError, NewProject> => {
  const request = useRequest();
  const client = useQueryClient();
  return useMutation({
    mutationFn: async ({ body }) => request<Project>('POST', '/projects', body),
    onSuccess: (project, { agentIds, groupIds }) => {
      swapProject(client, project);
      if (agentIds.length > 0 || groupIds.length > 0) {
        startAttach(client, request, { projectId: project.id, agentIds, groupIds });
      }
    },
  });
};

/**
 * A project's attach, for the strip under its header: where its latest attach stands, a retry that
 * sends the same attach again (never the create), and a dismiss that forgets a refusal.
 */
export const useProjectAttach = (
  projectId: number,
): {
  readonly outcome: AttachOutcome | null;
  readonly retry: () => void;
  readonly dismiss: () => void;
} => {
  const request = useRequest();
  const client = useQueryClient();
  const states = useMutationState({
    filters: { mutationKey: attachKey, predicate: attaches(projectId) },
    select: (mutation) => mutation.state as AttachState,
  });
  const latest = states.at(-1);
  // after a refusal, only what it did not reach is left to retry and to name
  const left = latest?.error instanceof AttachRefused ? latest.error : null;
  const agentIds = left?.agentIds ?? latest?.variables?.agentIds ?? [];
  const groupIds = left?.groupIds ?? latest?.variables?.groupIds ?? [];
  let outcome: AttachOutcome | null = null;
  if (latest?.status === 'pending') {
    outcome = { state: 'attaching', agentIds, groupIds };
  } else if (latest?.status === 'error') {
    outcome = {
      state: 'refused',
      agentIds,
      groupIds,
      reason: left === null ? describeFailure(latest.error).message : left.message,
    };
  }
  return {
    outcome,
    retry: () => startAttach(client, request, { projectId, agentIds, groupIds }),
    dismiss: () => dismissAttach(client, projectId),
  };
};
