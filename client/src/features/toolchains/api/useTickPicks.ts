import type { QueryClient, UseMutationResult } from '@tanstack/react-query';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';

import type { ProjectToolchainsInput, ProjectToolchainsView } from '@shared/validation/Toolchains';

import type { ApiError } from '../../library/api/http';
import type { PickEdit } from '../logic/picks';
import { withEdits } from '../logic/picks';
import { toolchainKeys } from './cache';

type SavePicks = UseMutationResult<ProjectToolchainsView, ApiError, ProjectToolchainsInput>;

const heldPicksOf = (client: QueryClient, projectId: number): ProjectToolchainsView['picks'] =>
  client.getQueryData<ProjectToolchainsView>(toolchainKeys.picks(projectId))?.picks ?? [];

export const useTickPicks = (
  projectId: number,
  save: SavePicks,
): {
  readonly waiting: ReadonlyArray<PickEdit>;
  readonly tick: (edit: PickEdit) => void;
} => {
  const client = useQueryClient();
  const [waiting, setWaiting] = useState<ReadonlyArray<PickEdit>>([]);
  const { isPending, isError, mutate } = save;
  useEffect(() => {
    if (isPending || waiting.length === 0) {
      return;
    }
    setWaiting([]);
    if (!isError) {
      mutate({ picks: withEdits(heldPicksOf(client, projectId), waiting) });
    }
  }, [isPending, isError, waiting, mutate, client, projectId]);
  return {
    waiting,
    tick: (edit) => {
      if (isPending) {
        setWaiting((queued) => [...queued, edit]);
      } else {
        mutate({ picks: withEdits(heldPicksOf(client, projectId), [edit]) });
      }
    },
  };
};
