import type { ReactElement } from 'react';

import { Icon } from '@/components/ui/Icon';
import { cx } from '@/lib/cx';

import type { ArtifactMark } from '../api/types';
import { shapeNames } from '../logic/marks';
import { MarkBadge } from './Atoms';

const sentAt = (iso: string): string =>
  new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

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
}): ReactElement => (
  <button
    type="button"
    onClick={() => onSelect(mark.id)}
    aria-current={selected}
    className={cx(
      'grid w-full cursor-pointer grid-cols-[24px_minmax(0,1fr)] gap-x-2.5 gap-y-1 border-0 border-b border-line px-3.5 py-2.5 text-left',
      selected
        ? 'bg-hover shadow-[inset_2px_0_0_var(--color-acc)]'
        : 'bg-transparent hover:bg-surface-2',
    )}
  >
    <MarkBadge number={mark.number} earlier={earlier} />
    <span className={cx('text-row break-words', earlier ? 'text-prose' : 'text-fg')}>
      {mark.comment === '' ? 'No comment' : mark.comment}
    </span>
    <span className="col-start-2 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-small text-dim">
      <span
        title={earlier ? 'Made on an earlier version' : 'Made on this version'}
        className={cx(
          'rounded-chip px-[5px] py-[3px] font-mono text-meta ring-1 ring-inset',
          earlier ? 'text-warn ring-warn-hair' : 'text-prose ring-line-strong',
        )}
      >
        v{mark.version}
      </span>
      {mark.sentAt === null ? (
        <span className="inline-flex items-center gap-[5px] text-mark">
          <span className="size-[7px] rounded-round ring-[1.5px] ring-mark ring-inset" />
          Not sent
        </span>
      ) : (
        <span className="inline-flex items-center gap-1 text-ok">
          <Icon name="check" size={12} />
          Sent {sentAt(mark.sentAt)}
        </span>
      )}
      <span>{shapeNames[mark.shape.type]}</span>
    </span>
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

const Group = ({ children }: { readonly children: ReactElement }): ReactElement => (
  <div className="flex items-center gap-2 px-3.5 pt-3 pb-1.5 text-small text-dim">{children}</div>
);

interface MarksListProps {
  readonly marks: ReadonlyArray<ArtifactMark>;
  readonly version: number;
  readonly selectedId: number | null;
  readonly onSelect: (id: number) => void;
}

/** The Marks tab: this version's marks, then the earlier ones, pinned where they were made. */
export const MarksList = ({
  marks,
  version,
  selectedId,
  onSelect,
}: MarksListProps): ReactElement => {
  const current = marks.filter((mark) => mark.version >= version);
  const earlier = marks.filter((mark) => mark.version < version);
  return (
    <div className="min-h-0 flex-1 overflow-auto">
      <Group>
        <>
          <b className="font-medium text-fg">On v{version}</b> · this version
        </>
      </Group>
      {current.length === 0 ? (
        <div className="grid gap-1.5 px-4 py-6 text-ui text-dim">
          No marks on v{version} yet. Pick a tool above and draw on the artifact.
        </div>
      ) : (
        current.map((mark) => (
          <Row
            key={mark.id}
            mark={mark}
            earlier={false}
            selected={selectedId === mark.id}
            onSelect={onSelect}
          />
        ))
      )}
      {earlier.length === 0 ? null : (
        <>
          <Group>
            <>
              <b className="font-medium text-fg">Earlier versions</b> · pinned where they were made
            </>
          </Group>
          {earlier.map((mark) => (
            <Row
              key={mark.id}
              mark={mark}
              earlier
              selected={selectedId === mark.id}
              onSelect={onSelect}
            />
          ))}
        </>
      )}
    </div>
  );
};
