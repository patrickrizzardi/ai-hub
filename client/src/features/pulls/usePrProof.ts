import { useEffect, useMemo, useRef } from 'react';

import { inBackground } from '@/lib/background';

import type { ApiError } from '../library/api/http';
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
 * The stored verdicts of one PR, newest first, and the one to show. The hub computes a verdict only
 * when none is stored yet; Try again recomputes after a failed first compute.
 */
export const usePrProof = (
  projectId: number,
  prNumber: number,
  wantedHeadSha: string | null,
): PrProof => {
  const stored = useStoredDoorVerdicts(projectId, prNumber);
  const compute = useComputeDoorVerdict(projectId, prNumber);
  const asked = useRef(false);
  const { mutate: computeVerdict } = compute;

  useEffect(() => {
    if (stored.isSuccess && stored.data.length === 0 && !asked.current) {
      asked.current = true;
      computeVerdict();
    }
  }, [stored.isSuccess, stored.data, computeVerdict]);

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
