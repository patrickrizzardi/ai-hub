import type { ArtifactMark } from '../api/types';
import type { DrawnMark } from '../components/MarkOverlay';
import type { EarlierMarks } from '../components/MarkToolbar';
import type { Draft } from '../useMarkDraft';
import { shiftShape } from './anchors';
import type { Point } from './marks';
import { initialsOfEmail, isOutside } from './marks';

/** One frame's marks to draw: all, or only the current version's when earlier ones are hidden. */
export const markShapes = (
  shown: {
    readonly marks: ReadonlyArray<ArtifactMark>;
    /** The artifact's version; marks from before it are earlier ones. */
    readonly version: number;
    readonly earlier: EarlierMarks;
    readonly selectedId: number | null;
    /** Where each mark's element now sits (by mark id); a mark not in it stays at its own px. */
    readonly anchors: ReadonlyMap<number, Point>;
  },
  drawing: { readonly draft: Draft | null; readonly nextNumber: number },
): Array<DrawnMark> => {
  const { marks, version, earlier, selectedId, anchors } = shown;
  const drawn: Array<DrawnMark> = marks
    .filter((mark) => earlier === 'dim' || mark.version >= version)
    .map((mark) => ({
      key: String(mark.id),
      number: mark.number,
      shape: shiftShape(mark.shape, anchors.get(mark.id)),
      earlierTag: mark.version < version ? `v${mark.version}` : null,
      outsideTag: isOutside(mark) ? initialsOfEmail(mark.authorEmail ?? '') : null,
      selected: mark.id === selectedId,
      draft: false,
    }));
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
