import type { ArtifactMark, MarkShape } from '../api/types';
import type { DrawnMark } from '../components/MarkOverlay';
import type { EarlierMarks } from '../components/MarkToolbar';
import type { Draft } from '../useMarkDraft';
import { shiftShape } from './anchors';
import type { Point } from './marks';
import { initialsOfMark, isGuest, isLive, isOutside } from './marks';

/** One frame's marks to draw: all, or only the current version's when earlier ones are hidden. */
export const markShapes = (
  shown: {
    readonly marks: ReadonlyArray<ArtifactMark>;
    /** The artifact's version; marks from before it are earlier ones. */
    readonly version: number;
    readonly earlier: EarlierMarks;
    readonly selectedId: number | null;
    readonly anchors: ReadonlyMap<number, Point>;
    readonly redraw?: { readonly markId: number; readonly shape: MarkShape | null } | null;
  },
  drawing: { readonly draft: Draft | null; readonly nextNumber: number },
): Array<DrawnMark> => {
  const { marks, version, earlier, selectedId, anchors, redraw = null } = shown;
  const drawn: Array<DrawnMark> = marks
    .filter(isLive)
    .filter((mark) => earlier === 'dim' || mark.version >= version)
    .map((mark) => ({
      key: String(mark.id),
      number: mark.number,
      shape: shiftShape(mark.shape, anchors.get(mark.id)),
      earlierTag: mark.version < version ? `v${mark.version}` : null,
      outsideTag: isOutside(mark) ? initialsOfMark(mark) : null,
      guestTag: isGuest(mark),
      selected: mark.id === selectedId,
      draft: false,
      replaced: mark.id === redraw?.markId && redraw.shape !== null,
    }));
  if (redraw !== null && redraw.shape !== null) {
    const redrawn = marks.find((mark) => mark.id === redraw.markId);
    drawn.push({
      key: 'draft',
      number: redrawn?.number ?? 0,
      shape: redraw.shape,
      earlierTag: null,
      outsideTag: redrawn === undefined || !isOutside(redrawn) ? null : initialsOfMark(redrawn),
      guestTag: redrawn !== undefined && isGuest(redrawn),
      selected: false,
      draft: true,
    });
  }
  if (drawing.draft !== null) {
    drawn.push({
      key: 'draft',
      number: drawing.nextNumber,
      shape: drawing.draft.shape,
      earlierTag: null,
      outsideTag: null,
      selected: false,
      draft: true,
    });
  }
  return drawn;
};
