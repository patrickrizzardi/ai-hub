import type { QueryClient } from '@tanstack/react-query';

import { applyVersioned } from '@/lib/liveCache';
import { readAgainWhenOut } from '@/lib/readAgainWhenOut';

export const applyVersionedToList = <Row extends { readonly id: number; readonly version: number }>(
  client: QueryClient,
  queryKey: ReadonlyArray<string>,
  row: Row,
  order: (left: Row, right: Row) => number,
): void => {
  client.setQueryData<Array<Row>>(queryKey, (list) => {
    if (list === undefined) {
      return undefined;
    }
    const next = applyVersioned(list, row, true);
    return next === null ? list : next.sort(order);
  });
  readAgainWhenOut(client, queryKey);
};
