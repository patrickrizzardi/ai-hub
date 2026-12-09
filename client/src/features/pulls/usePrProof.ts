import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useMemo, useRef } from 'react';

import type { ProjectPulls } from '@shared/validation/PullList';

import { inBackground } from '@/lib/background';

import type { ApiError } from '../library/api/http';
import { pullListKeys } from './api/pullListQueries';
import type { DoorVerdict } from './api/queries';
import { useComputeDoorVerdict, useStoredDoorVerdicts } from './api/queries';
import type { HeadChoice, ProofView } from './logic/proofView';
import { chooseHead, proofViewOf } from './logic/proofView';

export interface PrProof {
  readonly shown: { readonly view: ProofView; readonly choice: HeadChoice } | null;
  readonly failure: ApiError | null;
  readonly retry: () => void;
}

/**
 * The stored verdicts of one PR, newest first, and the one to show. Opening the page computes one
 * when the hub holds none for the PR's current head: none at all, or, when the pull list the user
 * came from is still cached, none for the head that list shows. The hub's own sweep makes most of
 * them first; Try again recomputes after a failed compute.
 */
export const usePrProof = (
  projectId: number,
  prNumber: number,
  wantedHeadSha: string | null,
): PrProof => {
  const stored = useStoredDoorVerdicts(projectId, prNumber);
  const compute = useComputeDoorVerdict(projectId, prNumber);
  const asked = useRef(false);
  const client = useQueryClient();
  const { mutate: computeVerdict } = compute;

  useEffect(() => {
    if (!stored.isSuccess || asked.current) {
      return;
    }
    const currentHead = client
      .getQueryData<ProjectPulls>(pullListKeys.ofProject(projectId))
      ?.pulls.find((pull) => pull.number === prNumber)?.headSha;
    const hasCurrent =
      currentHead === undefined
        ? stored.data.length > 0
        : stored.data.some((row) => row.headSha === currentHead);
    if (!hasCurrent) {
      asked.current = true;
      computeVerdict();
    }
  }, [stored.isSuccess, stored.data, computeVerdict, client, projectId, prNumber]);

  const storedRows: ReadonlyArray<DoorVerdict> | undefined = stored.data;
  const shown = useMemo(() => {
    const choice = storedRows === undefined ? null : chooseHead(storedRows, wantedHeadSha);
    return choice === null ? null : { view: proofViewOf(choice.shown), choice };
  }, [storedRows, wantedHeadSha]);

  let failure: ApiError | null = null;
  if (stored.isError) {
    failure = stored.error;
  } else if (compute.isError) {
    failure = compute.error;
  }
  const { refetch: refetchStored } = stored;
  return {
    shown,
    failure,
    retry: (): void => {
      if (stored.isError) {
        inBackground(refetchStored());
      } else {
        computeVerdict();
      }
    },
  };
};
