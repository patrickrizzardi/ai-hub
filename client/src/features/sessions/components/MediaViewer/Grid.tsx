import * as RadixDialog from '@radix-ui/react-dialog';
import type { ReactElement } from 'react';

import { Icon } from '@/components/ui/Icon';
import { cx } from '@/lib/cx';

import { imageUrl } from '../../api/uploads';
import type { ImageFilter } from '../../logic/viewer';
import { groupImages, groupSenderName } from '../../logic/viewer';
import { clockOf, fileName, Ring } from './parts';
import type { ViewProps } from './parts';

const filters: ReadonlyArray<{ readonly value: ImageFilter; readonly label: string }> = [
  { value: 'all', label: 'All' },
  { value: 'you', label: 'You' },
  { value: 'agents', label: 'Agents' },
];

export const GridView = ({
  state,
  images,
  agentName,
  act,
  closeRef,
}: Omit<ViewProps, 'onJump' | 'idle'>): ReactElement => {
  const yours = images.filter((image) => image.source === 'user').length;
  const counts: Record<ImageFilter, number> = {
    all: images.length,
    you: yours,
    agents: images.length - yours,
  };
  const groups = groupImages(images, state.filter);
  return (
    <div
      className={cx(
        'grid size-full max-h-[820px] max-w-[1100px] grid-rows-[auto_minmax(0,1fr)] overflow-hidden rounded-control bg-surface shadow-float ring-1 ring-line ring-inset',
        '@max-[600px]:max-h-none @max-[600px]:rounded-none',
      )}
    >
      <div className="flex flex-wrap items-center gap-2.5 border-b border-line py-3 pr-2.5 pl-4">
        <h3 className="m-0 flex items-baseline gap-2 text-[15px] leading-[1.2] font-semibold">
          Images{' '}
          <span className="font-mono text-small leading-none text-faint">{images.length}</span>
        </h3>
        <div
          role="group"
          aria-label="Show images from"
          className="inline-flex rounded-control bg-bg p-0.5 ring-1 ring-line ring-inset"
        >
          {filters.map((filter) => (
            <button
              type="button"
              key={filter.value}
              aria-pressed={state.filter === filter.value}
              onClick={() => act({ type: 'filter', filter: filter.value })}
              className={cx(
                'rounded-chip border-0 px-2.5 py-1.5 text-small leading-none font-medium whitespace-nowrap',
                state.filter === filter.value
                  ? 'bg-surface-2 text-fg ring-1 ring-line-strong ring-inset'
                  : 'bg-transparent text-dim',
              )}
            >
              {filter.label}
              <span className="ml-1 font-mono text-faint">{counts[filter.value]}</span>
            </button>
          ))}
        </div>
        <div className="ml-auto flex items-center gap-1.5">
          <RadixDialog.Close
            ref={closeRef}
            aria-label="Close"
            title="Close (Esc)"
            className="grid size-[30px] flex-none place-items-center rounded-control border-0 bg-transparent text-dim hover:bg-surface-2 hover:text-fg"
          >
            <Icon name="close" size={16} />
          </RadixDialog.Close>
        </div>
      </div>
      <div className="grid content-start gap-[18px] overflow-y-auto px-4 pt-3.5 pb-[18px] @max-[600px]:p-3">
        {groups.length === 0 ? <p className="m-0 text-ui text-dim">No images here yet.</p> : null}
        {groups.map((group) => (
          <section
            key={group.key}
            className="grid gap-2"
            aria-label={`Images from ${group.source === 'user' ? 'you' : groupSenderName(group, agentName)}`}
          >
            <div className="flex items-center gap-2 text-small leading-none font-medium text-dim">
              {group.source === 'user' ? (
                'You'
              ) : (
                <>
                  <Ring small />
                  {groupSenderName(group, agentName)}
                </>
              )}
              <time dateTime={group.createdAt} className="font-mono text-micro text-faint">
                {clockOf(group.createdAt)}
              </time>
            </div>
            <div className="grid grid-cols-[repeat(auto-fill,minmax(150px,1fr))] gap-1.5 @max-[600px]:grid-cols-3 @max-[600px]:gap-[3px]">
              {group.images.map(({ image, index }) => (
                <button
                  type="button"
                  key={image.id}
                  aria-label={`Open image ${index + 1}: ${image.path ?? image.name}`}
                  onClick={() => act({ type: 'open', index })}
                  className="relative aspect-[4/3] max-w-full cursor-zoom-in overflow-hidden rounded-chip border-0 bg-bg p-0 ring-1 ring-line ring-inset hover:ring-line-strong @max-[600px]:aspect-square"
                >
                  <img
                    src={imageUrl(image.id)}
                    alt=""
                    loading="lazy"
                    className="block size-full object-cover object-top"
                  />
                  <span className="absolute inset-x-0 bottom-0 truncate bg-linear-to-b from-transparent to-shade px-[7px] pt-3.5 pb-[5px] text-left font-mono text-[10.5px] leading-[1.2] text-fg @max-[600px]:hidden">
                    {fileName(image.name)}
                  </span>
                </button>
              ))}
            </div>
          </section>
        ))}
      </div>
    </div>
  );
};
