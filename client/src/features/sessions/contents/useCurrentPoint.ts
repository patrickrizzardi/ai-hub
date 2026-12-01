import { useSyncExternalStore } from 'react';

import type { ContentsPoint } from './points';
import type { ContentsModel } from './useContentsModel';

/** The point the reader is at, with its place in the list; null before the first point. Re-renders only when it changes. */
export const useCurrentPoint = (
  model: ContentsModel,
): { readonly point: ContentsPoint; readonly index: number } | null => {
  const key = useSyncExternalStore(model.current.subscribe, model.current.get);
  const index = model.points.findIndex((point) => point.key === key);
  const point = model.points[index];
  return point === undefined ? null : { point, index };
};
