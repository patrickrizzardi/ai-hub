import { routeScene } from '@/components/canvas/routing';
import type { Scene } from '@/components/canvas/routing';

import type { RunLayout } from './layout';

/**
 * The Running view's lines: the wrapped blocks' lines come routed in their gutters with the layout,
 * and routeScene routes the rest between the boxes.
 */
export const routeRunning = (layout: RunLayout, nameOf: (id: string) => string): Scene => {
  const rest = routeScene(layout.boxes, layout, nameOf);
  return { ...rest, lines: [...rest.lines, ...layout.routed] };
};
