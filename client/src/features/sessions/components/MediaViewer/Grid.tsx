import * as RadixDialog from '@radix-ui/react-dialog';
import type { ReactElement } from 'react';

import type { SessionFile } from '@shared/validation/SessionFile';

import { Icon } from '@/components/ui/Icon';
import { Spinner } from '@/components/ui/Spinner';
import { useMediaQuery } from '@/lib/useMediaQuery';

import {
  emptyWords,
  groupMedia,
  kindCounts,
  kindFilters,
  showEveryoneWords,
} from '../../logic/media';
import type {
  FromFilter,
  KindFilter,
  MediaGroup,
  MediaSender,
  PlacedMedia,
} from '../../logic/media';
import { FileRow } from '../FileList';
import { FileCell } from './FileCell';
import { ImageCell } from './ImageCell';
import { clockOf, Ring } from './parts';
import type { FilesLoad, ViewProps } from './parts';
import { Segments } from './Segments';
import type { SegmentOption } from './Segments';
import { VideoCell } from './VideoCell';
import { LINK_CLASS } from '@/components/ui/linkClass';
import { cx } from '@/lib/cx';

const fromFilters: ReadonlyArray<SegmentOption<FromFilter>> = [
  { value: 'all', label: 'All' },
  { value: 'you', label: 'You' },
  { value: 'agents', label: 'Agents' },
];

const phoneQuery = '(max-width: 600px)';

type GridProps = Omit<ViewProps, 'onJump' | 'idle' | 'lightbox'> & {
  readonly filesLoad: FilesLoad;
  readonly onFileOpened: (file: SessionFile) => void;
};

const filesPending = (kind: KindFilter): boolean => kind === 'video' || kind === 'file';

const countOf = (
  kind: KindFilter,
  counts: Record<KindFilter, number>,
  filesLoad: FilesLoad,
): number | string => {
  if (filesLoad.state === 'ready' || kind === 'all' || kind === 'image') {
    return counts[kind];
  }
  return filesLoad.state === 'loading' ? '…' : '?';
};

const FilesNotice = ({ retry }: { readonly retry: () => void }): ReactElement => (
  <div className="flex flex-wrap items-center gap-2 rounded-control bg-warn-soft px-3 py-2.5 text-ui text-fg ring-1 ring-warn-hair ring-inset">
    <span className="inline-flex text-warn">
      <Icon name="warn" size={16} />
    </span>
    Couldn’t load this session’s videos and files. Images are all here.
    <button
      type="button"
      onClick={retry}
      className="inline-flex h-7 items-center gap-1.5 rounded-control border-0 bg-surface-2 px-2.5 text-small leading-none font-medium text-fg ring-1 ring-control-edge ring-inset"
    >
      <Icon name="retry" size={14} />
      Retry
    </button>
  </div>
);

const Cell = ({
  placed,
  onOpen,
  onFileOpened,
}: {
  readonly placed: PlacedMedia;
  readonly onOpen: (lightboxIndex: number) => void;
  readonly onFileOpened: (file: SessionFile) => void;
}): ReactElement => {
  const { item, lightboxIndex } = placed;
  if (item.kind === 'file') {
    return <FileCell file={item.file} onOpened={onFileOpened} />;
  }
  const open = (): void => onOpen(lightboxIndex ?? 0);
  return item.kind === 'image' ? (
    <ImageCell image={item.image} onOpen={open} />
  ) : (
    <VideoCell file={item.file} onOpen={open} />
  );
};

const Group = ({
  group,
  senderName,
  phone,
  onOpen,
  onFileOpened,
}: {
  readonly group: MediaGroup;
  readonly senderName: (sender: MediaSender) => string;
  readonly phone: boolean;
  readonly onOpen: (lightboxIndex: number) => void;
  readonly onFileOpened: (file: SessionFile) => void;
}): ReactElement => {
  const sender = group.source === 'user' ? 'you' : senderName(group);
  const files = group.items.flatMap(({ item }) => (item.kind === 'file' ? [item.file] : []));
  const cells = phone ? group.items.filter(({ item }) => item.kind !== 'file') : group.items;
  return (
    <section className="grid gap-2" aria-label={`Media from ${sender}`}>
      <div className="flex items-center gap-2 text-small leading-none font-medium text-dim">
        {group.source === 'user' ? (
          'You'
        ) : (
          <>
            <Ring small />
            {group.source === 'forward' ? `${sender} · forwarded` : sender}
          </>
        )}
        <time dateTime={group.createdAt} className="font-mono text-micro text-faint">
          {clockOf(group.createdAt)}
        </time>
      </div>
      {cells.length === 0 ? null : (
        <div className="grid grid-cols-[repeat(auto-fill,minmax(168px,1fr))] gap-1.5 @max-[600px]:grid-cols-3 @max-[600px]:gap-[3px]">
          {cells.map((placed) => (
            <Cell
              key={placed.item.id}
              placed={placed}
              onOpen={onOpen}
              onFileOpened={onFileOpened}
            />
          ))}
        </div>
      )}
      {phone && files.length > 0 ? (
        <ul aria-label="Files" className="m-0 grid list-none gap-0.5 p-0">
          {files.map((file) => (
            <FileRow
              key={file.id}
              file={file}
              checkStored
              placement="media"
              onOpened={onFileOpened}
            />
          ))}
        </ul>
      ) : null}
    </section>
  );
};

const Empty = ({
  kind,
  from,
  onShowEveryone,
}: {
  readonly kind: KindFilter;
  readonly from: FromFilter;
  readonly onShowEveryone: () => void;
}): ReactElement => (
  <div className="grid justify-items-center gap-2 px-4 py-10 text-center text-ui text-dim">
    <span className="text-body font-medium text-fg">{emptyWords(kind, from)}</span>
    {from === 'all' ? null : (
      <button
        type="button"
        onClick={onShowEveryone}
        className={cx(
          LINK_CLASS,
          'inline-flex items-center border-0 bg-transparent px-0.5 py-1 text-label leading-none font-medium whitespace-nowrap',
        )}
      >
        {showEveryoneWords(kind)}
      </button>
    )}
  </div>
);

export const GridView = ({
  state,
  items,
  senderName,
  act,
  closeRef,
  filesLoad,
  onFileOpened,
}: GridProps): ReactElement => {
  const phone = useMediaQuery(phoneQuery);
  const counts = kindCounts(items, state.filter);
  const groups = groupMedia(items, state.kind, state.filter);
  const filesMissing = filesPending(state.kind) && filesLoad.state !== 'ready';
  const kindOptions = kindFilters.map<SegmentOption<KindFilter>>((filter) => ({
    value: filter.value,
    label: filter.label,
    count: countOf(filter.value, counts, filesLoad),
    busy: filesPending(filter.value) && filesLoad.state === 'loading',
  }));
  const open = (lightboxIndex: number): void => act({ type: 'open', index: lightboxIndex });
  return (
    <div className="grid size-full grid-rows-[auto_minmax(0,1fr)] overflow-hidden rounded-control bg-surface shadow-float ring-1 ring-line ring-inset @max-[600px]:rounded-none">
      <div className="flex flex-wrap items-center gap-2.5 border-b border-line py-3 pr-2.5 pl-4 @max-[600px]:gap-1 @max-[600px]:py-1 @max-[600px]:pr-0.5 @max-[600px]:pl-3">
        <h3 className="m-0 flex items-baseline gap-2 text-[15px] leading-[1.2] font-semibold">
          Media
          <span className="font-mono text-small leading-none font-normal text-dim">
            {items.length}
          </span>
        </h3>
        <div className="@max-[600px]:order-3 @max-[600px]:basis-full">
          <Segments
            label="Show"
            options={kindOptions}
            value={state.kind}
            onChange={(kind) => act({ type: 'kind', kind })}
            fill
          />
        </div>
        <div className="inline-flex items-center gap-1.5">
          <span className="text-small text-dim @max-[600px]:hidden">From</span>
          <Segments
            label="From"
            options={fromFilters}
            value={state.filter}
            onChange={(filter) => act({ type: 'filter', filter })}
          />
        </div>
        <div className="ml-auto flex items-center gap-1.5">
          <RadixDialog.Close
            ref={closeRef}
            aria-label="Close"
            title="Close (Esc)"
            className="grid size-[30px] flex-none place-items-center rounded-control border-0 bg-transparent text-dim hover:bg-surface-2 hover:text-fg @max-[600px]:size-11"
          >
            <Icon name="close" size={16} />
          </RadixDialog.Close>
        </div>
      </div>
      <div className="grid content-start gap-[18px] overflow-y-auto px-4 pt-3.5 pb-[18px] @max-[600px]:p-3">
        {filesLoad.state === 'error' ? <FilesNotice retry={filesLoad.retry} /> : null}
        {filesMissing && filesLoad.state === 'loading' ? (
          <div className="flex items-center gap-2 text-ui text-dim">
            <Spinner size={14} label="Loading files" />
            Loading this session’s videos and files…
          </div>
        ) : null}
        {groups.length === 0 && !filesMissing ? (
          <Empty
            kind={state.kind}
            from={state.filter}
            onShowEveryone={() => act({ type: 'filter', filter: 'all' })}
          />
        ) : null}
        {groups.map((group) => (
          <Group
            key={group.key}
            group={group}
            senderName={senderName}
            phone={phone}
            onOpen={open}
            onFileOpened={onFileOpened}
          />
        ))}
      </div>
    </div>
  );
};
