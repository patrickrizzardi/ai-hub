import type { ArtifactDetail } from '../api/types';
import type { DrawnMark } from '../components/MarkOverlay';
import type { EarlierMarks } from '../components/MarkToolbar';
import type { Draft } from '../useMarkDraft';

/** The marks to draw: all, or only the current version's when earlier ones are hidden. */
export const markShapes = (
  artifact: ArtifactDetail,
  earlier: EarlierMarks,
  selectedId: number | null,
  drawing: { readonly draft: Draft | null; readonly nextNumber: number },
): Array<DrawnMark> => {
  const drawn: Array<DrawnMark> = artifact.marks
    .filter((mark) => earlier === 'dim' || mark.version >= artifact.version)
    .map((mark) => ({
      key: String(mark.id),
      number: mark.number,
      shape: mark.shape,
      earlierTag: mark.version < artifact.version ? `v${mark.version}` : null,
      selected: mark.id === selectedId,
      draft: false,
    }));
  if (drawing.draft !== null) {
    drawn.push({
      key: 'draft',
      number: drawing.nextNumber,
      shape: drawing.draft.shape,
      earlierTag: null,
      selected: false,
      draft: true,
    });
  }
  return drawn;
};
