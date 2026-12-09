import { useEffect, useMemo, useRef } from 'react';

import { inBackground } from '@/lib/background';

import type { ApiError } from '../library/api/http';
import { useProjectPulls } from './api/pullListQueries';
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
 * when the hub holds none for the PR's current head: none at all, or, when the project's pull list
 * can be read (cached from the page the user came from, or read on opening), none for the head that
 * list shows. A list that cannot be read leaves only the none-at-all case. The hub's own sweep makes
 * most of them first; Try again recomputes after a failed compute.
 */
export const usePrProof = (
  projectId: number,
  prNumber: number,
  wantedHeadSha: string | null,
): PrProof => {
  const stored = useStoredDoorVerdicts(projectId, prNumber);
  const compute = useComputeDoorVerdict(projectId, prNumber);
  const asked = useRef(false);
  const pulls = useProjectPulls(projectId);
  const { mutate: computeVerdict } = compute;

  useEffect(() => {
    if (!stored.isSuccess || pulls.isPending || asked.current) {
      return;
    }
    const currentHead = pulls.data?.pulls.find((pull) => pull.number === prNumber)?.headSha;
    const hasCurrent =
      currentHead === undefined
        ? stored.data.length > 0
        : stored.data.some((row) => row.headSha === currentHead);
    if (!hasCurrent) {
      asked.current = true;
      computeVerdict();
    }
  }, [stored.isSuccess, stored.data, computeVerdict, pulls.isPending, pulls.data, prNumber]);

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
