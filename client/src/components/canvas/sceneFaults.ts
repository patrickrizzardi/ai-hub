import { segmentHitsBox, segmentsOverlap } from './collisions';
import type { Scene } from './routing';
import { segmentsOf } from './routing';

/**
 * The faults in a routed scene, each in words: a line with no route, a segment inside a box, two
 * lines sharing a segment. Empty when the scene is clean.
 */
export const sceneFaults = (scene: Scene): Array<string> => {
  const faults: Array<string> = [];
  const tolerance = 0.6;
  for (const line of scene.lines) {
    if (line.err !== undefined) {
      faults.push(`line ${line.id} has no route: ${line.err}`);
    }
    segmentsOf(line.pts).forEach((segment, index) => {
      for (const [id, box] of Object.entries(scene.boxes)) {
        if (segmentHitsBox(segment, box, -tolerance)) {
          faults.push(`line ${line.id} segment ${index} enters box ${id}`);
        }
      }
    });
  }
  scene.lines.forEach((a, i) => {
    for (const b of scene.lines.slice(i + 1)) {
      const shared = segmentsOf(a.pts).some((s) =>
        segmentsOf(b.pts).some((t) => segmentsOverlap(s, t, tolerance)),
      );
      if (shared) {
        faults.push(`lines ${a.id} and ${b.id} share a segment`);
      }
    }
  });
  return faults;
};
