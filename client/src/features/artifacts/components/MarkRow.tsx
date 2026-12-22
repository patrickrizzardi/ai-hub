import type { ReactElement } from 'react';

import { Icon } from '@/components/ui/Icon';
import { cx } from '@/lib/cx';

import type { ArtifactMark } from '../api/types';
import { isOutside, shapeNames } from '../logic/marks';
import type { MarkEditing } from '../useMarkEditing';
import { MarkBadge } from './Atoms';
import { MarkEditBox } from './MarkEditBox';
import { RowActions, UndoLine } from './MarkRowActions';
import { EditedNote, madeAt, OutsideTag, SentBlock, Status, VersionChip } from './MarkRowStatus';

const HATCH =
  'repeating-linear-gradient(135deg, transparent 0 8px, rgb(255 255 255 / 0.018) 8px 16px)';

const commentLook = (tombstone: boolean, earlier: boolean): string => {
  if (tombstone) return 'text-dim line-through decoration-edge';
  return earlier ? 'text-prose' : 'text-fg';
};

const Saved = (): ReactElement => (
  <span className="inline-flex items-center gap-1 text-ok">
    <Icon name="check" size={12} />
    Saved
  </span>
);

const Meta = ({
  mark,
  earlier,
  saved,
}: {
  readonly mark: ArtifactMark;
  readonly earlier: boolean;
  readonly saved: boolean;
}): ReactElement => {
  const outside = isOutside(mark);
  const tail = (
    <>
      {saved ? <Saved /> : <Status mark={mark} />}
      <span>{shapeNames[mark.shape.type]}</span>
      <span className="font-mono">{madeAt(mark.createdAt)}</span>
      <EditedNote mark={mark} />
    </>
  );
  return (
    <>
      <span className="col-start-2 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-small text-dim">
        <VersionChip version={mark.version} earlier={earlier} />
        {outside ? <OutsideTag /> : tail}
      </span>
      {outside ? (
        <>
          <span className="col-start-2 text-small break-all text-prose">{mark.authorEmail}</span>
          <span className="col-start-2 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-small text-dim">
            {tail}
          </span>
        </>
      ) : null}
    </>
  );
};

export const Row = ({
  mark,
  earlier,
  selected,
  onSelect,
  editing,
}: {
  readonly mark: ArtifactMark;
  readonly earlier: boolean;
  readonly selected: boolean;
  readonly onSelect: (id: number) => void;
  readonly editing: MarkEditing;
}): ReactElement => {
  const outside = isOutside(mark);
  if (editing.undoing.has(mark.id)) {
    return <UndoLine mark={mark} editing={editing} />;
  }
  if (editing.editing?.id === mark.id) {
    return <MarkEditBox mark={mark} editing={editing} />;
  }
  const tombstone = mark.deletedAt !== null;
  const shownComment = tombstone ? (mark.sent?.comment ?? mark.comment) : mark.comment;
  const edge = outside ? 'var(--color-mark-ext)' : 'var(--color-acc)';
  return (
    <div
      className={cx(
        'border-b border-line',
        selected ? 'bg-hover' : 'bg-transparent hover:bg-surface-2',
      )}
      style={{
        ...(selected ? { boxShadow: `inset 2px 0 0 ${edge}` } : {}),
        ...(tombstone ? { backgroundImage: HATCH } : {}),
      }}
    >
      <button
        type="button"
        onClick={() => onSelect(mark.id)}
        aria-current={selected}
        className="grid w-full cursor-pointer grid-cols-[24px_minmax(0,1fr)] gap-x-2.5 gap-y-1 border-0 bg-transparent px-3.5 py-2.5 text-left"
      >
        <MarkBadge number={mark.number} earlier={earlier} outside={outside} gone={tombstone} />
        <span className={cx('text-row break-words', commentLook(tombstone, earlier))}>
          {shownComment === '' ? 'No comment' : shownComment}
        </span>
        <Meta mark={mark} earlier={earlier} saved={editing.savedId === mark.id} />
        <SentBlock mark={mark} />
        {mark.elementSelector === null ? null : (
          <code
            title={mark.elementSelector}
            className="col-start-2 truncate font-mono text-meta text-dim"
          >
            {mark.elementSelector}
          </code>
        )}
        {mark.elementSnippet === null || mark.elementSnippet === '' ? null : (
          <span className="col-start-2 text-small text-prose">“{mark.elementSnippet}”</span>
        )}
      </button>
      {selected && !tombstone ? <RowActions mark={mark} editing={editing} /> : null}
    </div>
  );
};
