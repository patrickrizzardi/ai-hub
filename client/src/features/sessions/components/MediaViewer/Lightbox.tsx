import * as RadixDialog from '@radix-ui/react-dialog';
import type { ReactElement, TouchEvent } from 'react';
import { useRef } from 'react';

import { buttonClasses } from '@/components/ui/Button';
import { Icon } from '@/components/ui/Icon';
import { cx } from '@/lib/cx';

import { imageUrl } from '../../api/uploads';
import { formatBytes } from '../../logic/upload';
import { BarButton, clockOf, fileName, Who } from './parts';
import type { ViewProps } from './parts';

const swipePx = 50;

export const ImageView = ({
  state,
  images,
  agentName,
  act,
  onJump,
  idle,
  closeRef,
}: ViewProps): ReactElement | null => {
  const image = images[state.index];
  const swipe = useRef<number | null>(null);
  if (image === undefined) {
    return null;
  }
  const full = state.view === 'full';
  const first = state.index === 0;
  const last = state.index === images.length - 1;
  const fade = full && idle ? 'opacity-0' : 'opacity-100';
  const nav = (direction: 'prev' | 'next'): ReactElement => (
    <button
      type="button"
      aria-label={direction === 'prev' ? 'Previous image' : 'Next image'}
      disabled={direction === 'prev' ? first : last}
      onClick={() => act({ type: 'step', by: direction === 'prev' ? -1 : 1 })}
      className={cx(
        'absolute top-1/2 z-[2] grid size-10 -translate-y-1/2 place-items-center rounded-control border-0 text-fg ring-1 ring-line-strong transition-opacity ring-inset hover:bg-hover disabled:cursor-default disabled:opacity-30',
        full ? 'bg-glass' : 'bg-surface-2',
        direction === 'prev' ? 'left-3' : 'right-3',
        '@max-[600px]:hidden',
        idle && full ? 'opacity-0' : '',
      )}
    >
      <Icon name={direction === 'prev' ? 'left' : 'right'} size={20} />
    </button>
  );
  const footNav = (direction: 'prev' | 'next'): ReactElement => (
    <button
      type="button"
      aria-label={direction === 'prev' ? 'Previous image' : 'Next image'}
      disabled={direction === 'prev' ? first : last}
      onClick={() => act({ type: 'step', by: direction === 'prev' ? -1 : 1 })}
      className={cx(buttonClasses('secondary', 'sm'), 'h-9 w-11 px-0 py-0 disabled:opacity-35')}
    >
      <Icon name={direction === 'prev' ? 'left' : 'right'} size={16} />
    </button>
  );
  const onTouchStart = (event: TouchEvent): void => {
    swipe.current = event.touches[0]?.clientX ?? null;
  };
  const onTouchEnd = (event: TouchEvent): void => {
    const from = swipe.current;
    const to = event.changedTouches[0]?.clientX;
    swipe.current = null;
    if (from !== null && to !== undefined && Math.abs(to - from) > swipePx) {
      act({ type: 'step', by: to < from ? 1 : -1 });
    }
  };
  const bar = cx(
    'flex min-w-0 items-center gap-2.5',
    full
      ? cx('absolute inset-x-0 z-[2] border-0 px-3.5 py-3 transition-opacity', fade)
      : 'py-[9px] pr-2.5 pl-3.5',
  );
  return (
    <div
      className={cx(
        'grid size-full overflow-hidden',
        full
          ? 'relative grid-rows-[minmax(0,1fr)] bg-black'
          : cx(
              'max-h-[820px] max-w-[1100px] grid-rows-[auto_minmax(0,1fr)_auto_auto] rounded-control bg-surface shadow-float ring-1 ring-line ring-inset',
              '@max-[600px]:max-h-none @max-[600px]:grid-rows-[auto_minmax(0,1fr)_auto] @max-[600px]:rounded-none',
            ),
      )}
    >
      <div
        className={cx(
          bar,
          full
            ? 'top-0 bg-linear-to-b from-shade to-transparent pt-[max(12px,env(safe-area-inset-top))]'
            : 'border-b border-line',
        )}
      >
        <div className="flex min-w-0 flex-1 items-center gap-2.5">
          <span className="font-mono text-small leading-none font-medium whitespace-nowrap text-dim tabular-nums">
            {state.index + 1} / {images.length}
          </span>
          <Who image={image} agentName={agentName} />
          <time
            dateTime={image.createdAt}
            className="font-mono text-meta leading-none whitespace-nowrap text-faint @max-[600px]:hidden"
          >
            {clockOf(image.createdAt)}
          </time>
        </div>
        <div className="flex flex-none gap-0.5">
          <BarButton
            icon="grid"
            label="All images"
            title="All images (G)"
            onClick={() => act({ type: 'grid' })}
          />
          <a
            href={imageUrl(image.id)}
            download={fileName(image.name)}
            aria-label="Download"
            title="Download"
            className="grid size-[30px] flex-none place-items-center rounded-control text-dim hover:bg-surface-2 hover:text-fg"
          >
            <Icon name="download" size={16} />
          </a>
          <BarButton
            icon={full ? 'exitFullscreen' : 'fullscreen'}
            label={full ? 'Leave full screen' : 'Full screen'}
            title={full ? 'Leave full screen (Esc)' : 'Full screen (F)'}
            onClick={() => act({ type: 'full' })}
            className="@max-[600px]:hidden"
          />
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
      <div
        className={cx(
          'relative grid min-h-0 place-items-center',
          full ? 'bg-black p-0' : 'bg-bg px-16 py-4 @max-[600px]:p-2',
        )}
        onTouchStart={onTouchStart}
        onTouchEnd={onTouchEnd}
      >
        {nav('prev')}
        <img
          key={image.id}
          src={imageUrl(image.id)}
          alt={fileName(image.name)}
          width={image.width}
          height={image.height}
          className={cx(
            'block size-auto max-h-full min-h-0 max-w-full object-contain',
            full ? '' : 'rounded-chip ring-1 ring-line',
          )}
        />
        {nav('next')}
      </div>
      <div
        className={cx(
          bar,
          'flex-wrap @max-[600px]:gap-2',
          full
            ? 'bottom-0 bg-linear-to-t from-shade to-transparent pb-[max(12px,env(safe-area-inset-bottom))]'
            : 'border-t border-line',
        )}
      >
        <span className="flex min-w-0 flex-1 font-mono text-small leading-[1.3] whitespace-nowrap text-dim @max-[600px]:order-first @max-[600px]:basis-full">
          <span className="min-w-0 truncate">{image.path ?? image.name}</span>
          <span className="flex-none text-faint">
            &nbsp;· {image.width} × {image.height} · {formatBytes(image.bytes)}
          </span>
        </span>
        <button
          type="button"
          onClick={() => onJump(image)}
          className="inline-flex items-center gap-[5px] border-0 bg-transparent px-0.5 py-1 text-label leading-none font-medium whitespace-nowrap text-acc underline decoration-acc-dash underline-offset-[3px]"
        >
          Jump to message
          <Icon name="jump" size={14} />
        </button>
        <span className="ml-auto hidden gap-1.5 @max-[600px]:flex">
          {footNav('prev')}
          {footNav('next')}
        </span>
      </div>
      {full ? null : (
        <div className="flex gap-1 overflow-x-auto border-t border-line bg-surface px-2.5 py-2 @max-[600px]:hidden">
          {images.map((other, at) => (
            <button
              type="button"
              key={other.id}
              aria-label={`Image ${at + 1}`}
              aria-current={at === state.index}
              onClick={() => act({ type: 'open', index: at })}
              className={cx(
                'h-9 w-[52px] flex-none overflow-hidden rounded-chip border-0 bg-bg p-0 ring-1 ring-line ring-inset',
                at === state.index
                  ? 'opacity-100 outline-2 -outline-offset-2 outline-acc'
                  : 'opacity-50',
              )}
            >
              <img
                src={imageUrl(other.id)}
                alt=""
                loading="lazy"
                className="block size-full object-cover"
              />
            </button>
          ))}
        </div>
      )}
    </div>
  );
};
