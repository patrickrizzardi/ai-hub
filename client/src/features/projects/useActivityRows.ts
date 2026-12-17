import { useMemo } from 'react';

import { useRunningWindow, useSessionsByIds } from '@/features/sessions/api/boundedReads';
import type { SessionView } from '@/features/sessions/api/types';

export const useActivityRows = (): ReadonlyArray<SessionView> | undefined => {
  const window = useRunningWindow().data?.rows;
  const watched = useSessionsByIds(
    (window ?? []).flatMap((row) => (row.active && row.observes !== null ? [row.observes] : [])),
    { withAncestors: true },
  ).data;
  return useMemo(() => {
    if (window === undefined) {
      return undefined;
    }
    const byId = new Map(window.map((row) => [row.id, row]));
    for (const row of watched ?? []) {
      byId.set(row.id, row);
    }
    return [...byId.values()];
  }, [window, watched]);
};
