import type { ReactElement } from 'react';

import { Icon } from '@/components/ui/Icon';
import { cx } from '@/lib/cx';

import type { ArtifactMark } from '../api/types';
import { clockTime, dayStamp } from '../share/logic/expiry';
import { isOutside, shapeNames } from '../logic/marks';
import { MarkBadge } from './Atoms';

const sentAt = (iso: string): string =>
  new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

const OutsideTag = (): ReactElement => (
  <span className="inline-flex items-center gap-1 rounded-chip px-[5px] py-[3px] text-meta text-mark-ext ring-1 ring-mark-ext-edge ring-inset">
    <Icon name="userPlus" size={12} />
    Outside
  </span>
);

const madeAt = (iso: string): string => {
  const at = new Date(iso);
  return `${dayStamp(at)} ${clockTime(at)}`;
};

const Status = ({ mark }: { readonly mark: ArtifactMark }): ReactElement =>
  mark.sentAt === null ? (
    <span className="inline-flex items-center gap-[5px] text-mark">
      <span className="size-[7px] rounded-round ring-[1.5px] ring-mark ring-inset" />
      Not sent
    </span>
  ) : (
    <span className="inline-flex items-center gap-1 text-ok">
      <Icon name="check" size={12} />
      Sent {sentAt(mark.sentAt)}
    </span>
  );

const VersionChip = ({
  version,
  earlier,
}: {
  readonly version: number;
  readonly earlier: boolean;
}): ReactElement => (
  <span
    title={earlier ? 'Made on an earlier version' : 'Made on this version'}
    className={cx(
      'rounded-chip px-[5px] py-[3px] font-mono text-meta ring-1 ring-inset',
      earlier ? 'text-warn ring-warn-hair' : 'text-prose ring-line-strong',
    )}
  >
    v{version}
  </span>
);

export const Row = ({
  mark,
  earlier,
  selected,
  onSelect,
}: {
  readonly mark: ArtifactMark;
  readonly earlier: boolean;
  readonly selected: boolean;
  readonly onSelect: (id: number) => void;
}): ReactElement => {
  const outside = isOutside(mark);
  const edge = outside ? 'var(--color-mark-ext)' : 'var(--color-acc)';
  return (
    <button
      type="button"
      onClick={() => onSelect(mark.id)}
      aria-current={selected}
      className={cx(
        'grid w-full cursor-pointer grid-cols-[24px_minmax(0,1fr)] gap-x-2.5 gap-y-1 border-0 border-b border-line px-3.5 py-2.5 text-left',
        selected ? 'bg-hover' : 'bg-transparent hover:bg-surface-2',
      )}
      style={selected ? { boxShadow: `inset 2px 0 0 ${edge}` } : undefined}
    >
      <MarkBadge number={mark.number} earlier={earlier} outside={outside} />
      <span className={cx('text-row break-words', earlier ? 'text-prose' : 'text-fg')}>
        {mark.comment === '' ? 'No comment' : mark.comment}
      </span>
      <span className="col-start-2 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-small text-dim">
        <VersionChip version={mark.version} earlier={earlier} />
        {outside ? <OutsideTag /> : <Status mark={mark} />}
        {outside ? null : <span>{shapeNames[mark.shape.type]}</span>}
        {outside ? null : <span className="font-mono">{madeAt(mark.createdAt)}</span>}
      </span>
      {outside ? (
        <>
          <span className="col-start-2 text-small break-all text-prose">{mark.authorEmail}</span>
          <span className="col-start-2 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-small text-dim">
            <Status mark={mark} />
            <span>{shapeNames[mark.shape.type]}</span>
            <span className="font-mono">{madeAt(mark.createdAt)}</span>
          </span>
        </>
      ) : null}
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
  );
};
