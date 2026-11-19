import * as RadixDialog from '@radix-ui/react-dialog';
import type { KeyboardEvent, ReactElement, ReactNode, RefObject, TouchEvent } from 'react';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';

import type { SessionImage } from '@shared/validation/SessionImage';

import { buttonClasses } from '@/components/ui/Button';
import { Icon } from '@/components/ui/Icon';
import type { IconName } from '@/components/ui/Icon';
import { cx } from '@/lib/cx';

import { imageUrl } from '../api/uploads';
import { formatBytes } from '../logic/upload';
import type { ImageFilter, ViewerAction, ViewerState } from '../logic/viewer';
import {
  groupImages,
  groupSenderName,
  imageSenderName,
  keyAction,
  viewerStep,
  withImage,
} from '../logic/viewer';

/*
 * The session's one image viewer (docs/mockups/chat-images.html, parts 3 to 6): the lightbox an
 * inline image opens, full screen, and the grid of every image the header's Images button opens.
 * Every image of the session is in it, oldest first, so the arrows step through the whole session.
 */

export interface ImageViewerApi {
  /** Opens the lightbox at `image`; `from` is the control that opened it, which gets focus back. */
  readonly open: (image: SessionImage, from?: HTMLElement) => void;
  /** Opens the grid of every image; `from` as for `open`. */
  readonly openGrid: (from?: HTMLElement) => void;
}

const ViewerContext = createContext<ImageViewerApi | null>(null);

/** The viewer of the session the component sits in; null outside one (a test of a row alone). */
export const useImageViewer = (): ImageViewerApi | null => useContext(ViewerContext);

const clockWords = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit' });

/** "21:40", the time an image was posted, in the reader's time zone. */
const clockOf = (iso: string): string => {
  const ms = Date.parse(iso);
  return Number.isNaN(ms) ? '' : clockWords.format(ms);
};

/** The last part of a path. */
const fileName = (name: string): string => name.split('/').pop() ?? name;

/** The element the browser shows full screen; null where none is, or the browser has no full screen. */
const fullscreenNow = (): Element | null =>
  (document as { fullscreenElement?: Element | null }).fullscreenElement ?? null;

/** Two seconds without the pointer moving hides full screen's controls. */
const idleAfterMs = 2_000;
/** A horizontal swipe longer than this steps to the next or previous image. */
const swipePx = 50;

const Ring = ({ small = false }: { readonly small?: boolean }): ReactElement => (
  <span
    aria-hidden="true"
    className={cx(
      'grid flex-none place-items-center rounded-round border-[1.5px] border-acc',
      small ? 'size-[13px]' : 'size-4',
    )}
  >
    <span className={cx('rounded-round bg-acc', small ? 'size-1' : 'size-[5px]')} />
  </span>
);

/** Who posted an image: your tag, or the agent's ring and name. */
const Who = ({
  image,
  agentName,
}: {
  readonly image: SessionImage;
  readonly agentName: string;
}): ReactElement =>
  image.source === 'user' ? (
    <span className="rounded-chip bg-acc-tint px-1.5 py-[3px] text-micro leading-none font-medium text-fg ring-1 ring-acc-hair ring-inset">
      You
    </span>
  ) : (
    <span className="flex items-center gap-2 text-small leading-none font-semibold whitespace-nowrap text-fg">
      <Ring />
      {imageSenderName(image, agentName)}
    </span>
  );

/** A quiet 30px square button in the viewer's bars. */
const BarButton = ({
  icon,
  label,
  title,
  onClick,
  className,
}: {
  readonly icon: IconName;
  readonly label: string;
  readonly title?: string;
  readonly onClick: () => void;
  readonly className?: string;
}): ReactElement => (
  <button
    type="button"
    aria-label={label}
    title={title ?? label}
    onClick={onClick}
    className={cx(
      'grid size-[30px] flex-none place-items-center rounded-control border-0 bg-transparent text-dim hover:bg-surface-2 hover:text-fg',
      className,
    )}
  >
    <Icon name={icon} size={16} />
  </button>
);

interface ViewProps {
  readonly state: ViewerState;
  readonly images: ReadonlyArray<SessionImage>;
  readonly agentName: string;
  readonly act: (action: ViewerAction) => void;
  readonly onJump: (image: SessionImage) => void;
  readonly idle: boolean;
  readonly closeRef: RefObject<HTMLButtonElement | null>;
}

/** The lightbox, and full screen: one image as large as it goes, the controls around it. */
const ImageView = ({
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
        {/* a long name gives way; its size always shows whole */}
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

const filters: ReadonlyArray<{ readonly value: ImageFilter; readonly label: string }> = [
  { value: 'all', label: 'All' },
  { value: 'you', label: 'You' },
  { value: 'agents', label: 'Agents' },
];

/** Every image of the session in a grid, grouped by message, newest at the bottom like the chat. */
const GridView = ({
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

interface ProviderProps {
  /** Every image of the session, oldest first. */
  readonly images: ReadonlyArray<SessionImage>;
  /** The session's agent, named on its images. */
  readonly agentName: string;
  /** The viewer closed to show the message that carried `image`. */
  readonly onJump: (image: SessionImage) => void;
  /** Told the ids of images the user has now looked at, for the header's unseen edge. */
  readonly onSeen: (ids: ReadonlyArray<string>) => void;
  readonly children: ReactNode;
}

/** Holds the viewer of one session and opens it for the images and the button under it. */
export const ImageViewerProvider = ({
  images: listed,
  agentName,
  onJump,
  onSeen,
  children,
}: ProviderProps): ReactElement => {
  // an image opened before the list has it (your own, before its event arrives) joins it here
  const [extra, setExtra] = useState<ReadonlyArray<SessionImage>>([]);
  const images = useMemo(() => {
    const merged = extra.reduce<Array<SessionImage>>(
      (all, image) => (all.some((held) => held.id === image.id) ? all : withImage(all, image)),
      [...listed],
    );
    return merged.sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt));
  }, [listed, extra]);
  const [state, setState] = useState<ViewerState | null>(null);
  const [idle, setIdle] = useState(false);
  const content = useRef<HTMLDivElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const count = useRef(images.length);
  count.current = images.length;

  const act = useCallback((action: ViewerAction): void => {
    setState((held) => viewerStep(held, action, count.current));
  }, []);

  // an image to open once the list holds it: its place is only known then
  const pendingOpen = useRef<string | null>(null);
  const [openTick, setOpenTick] = useState(0);
  // the viewer closed to show a message: focus stays where the jump puts it
  const jumping = useRef(false);
  // what opened the viewer, which focus returns to when it closes: there is no Radix trigger
  const opener = useRef<HTMLElement | null>(null);
  const shown = useRef(false);
  shown.current = state !== null;
  const noteOpener = useCallback((from: HTMLElement | undefined): void => {
    if (!shown.current) {
      opener.current = from ?? null;
    }
  }, []);
  const api = useMemo<ImageViewerApi>(
    () => ({
      open: (image, from): void => {
        noteOpener(from);
        setExtra((held) => (held.some((one) => one.id === image.id) ? held : [...held, image]));
        pendingOpen.current = image.id;
        setOpenTick((tick) => tick + 1);
      },
      openGrid: (from): void => {
        noteOpener(from);
        act({ type: 'grid' });
      },
    }),
    [act, noteOpener],
  );
  useEffect(() => {
    const id = pendingOpen.current;
    if (id === null) {
      return;
    }
    const index = images.findIndex((image) => image.id === id);
    if (index !== -1) {
      pendingOpen.current = null;
      setState(viewerStep(null, { type: 'open', index }, images.length));
    }
  }, [images, openTick]);

  // what the user has looked at: the image shown, or every image when the grid is open
  const shownId =
    state === null || state.view === 'grid' ? null : (images[state.index]?.id ?? null);
  useEffect(() => {
    if (state?.view === 'grid') {
      onSeen(images.map((image) => image.id));
    } else if (shownId !== null) {
      onSeen([shownId]);
    }
  }, [state?.view, shownId, images, onSeen]);

  // full screen is the browser's own where it allows it; where it refuses, the view fills the window
  const view = state?.view ?? null;
  useEffect(() => {
    const element = content.current;
    if (view === 'full') {
      if (
        element !== null &&
        fullscreenNow() === null &&
        typeof (element as Partial<Element>).requestFullscreen === 'function'
      ) {
        element.requestFullscreen().catch(() => undefined);
      }
      return undefined;
    }
    if (fullscreenNow() !== null) {
      document.exitFullscreen().catch(() => undefined);
    }
    return undefined;
  }, [view]);
  useEffect(() => {
    const left = (): void => {
      if (fullscreenNow() === null) {
        act({ type: 'leftFull' });
      }
    };
    document.addEventListener('fullscreenchange', left);
    return (): void => document.removeEventListener('fullscreenchange', left);
  }, [act]);

  // full screen's controls fade after a while without the pointer moving
  const idleTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const wake = useCallback((): void => {
    if (idleTimer.current !== null) {
      clearTimeout(idleTimer.current);
    }
    setIdle(false);
    idleTimer.current = setTimeout(() => setIdle(true), idleAfterMs);
  }, []);
  useEffect(() => {
    if (view === 'full') {
      wake();
    }
    return (): void => {
      if (idleTimer.current !== null) {
        clearTimeout(idleTimer.current);
        idleTimer.current = null;
      }
      setIdle(false);
    };
  }, [view, wake]);

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    // a key wakes full screen's hidden controls, as the pointer does
    if (view === 'full') {
      wake();
    }
    if (event.key === 'Escape' || event.altKey || event.ctrlKey || event.metaKey) {
      return;
    }
    const action = keyAction(event.key);
    if (action !== null) {
      event.preventDefault();
      act(action);
    }
  };

  const jump = (image: SessionImage): void => {
    jumping.current = true;
    act({ type: 'close' });
    onJump(image);
  };

  const label =
    state?.view === 'grid'
      ? 'Images in this session'
      : `Image ${(state?.index ?? 0) + 1} of ${images.length}`;

  return (
    <ViewerContext value={api}>
      {children}
      <RadixDialog.Root
        open={state !== null}
        onOpenChange={(open) => {
          if (!open) {
            act({ type: 'close' });
          }
        }}
      >
        <RadixDialog.Portal>
          <RadixDialog.Content
            ref={content}
            aria-describedby={undefined}
            onOpenAutoFocus={(event) => {
              event.preventDefault();
              closeRef.current?.focus({ preventScroll: true });
            }}
            onCloseAutoFocus={(event) => {
              event.preventDefault();
              const back = opener.current;
              opener.current = null;
              // a jump leaves focus where it landed; otherwise back to the tile or button
              if (jumping.current) {
                jumping.current = false;
              } else if (back?.isConnected === true) {
                back.focus({ preventScroll: true });
              }
            }}
            onEscapeKeyDown={(event) => {
              // Escape steps back a level (full screen, then the grid) before it closes
              event.preventDefault();
              act({ type: 'escape' });
            }}
            onKeyDown={onKeyDown}
            onMouseMove={view === 'full' ? wake : undefined}
            onFocus={view === 'full' ? wake : undefined}
            className={cx(
              '@container fixed inset-0 z-30 outline-none',
              view === 'full' ? 'grid bg-black' : '',
            )}
          >
            <RadixDialog.Title className="sr-only">{label}</RadixDialog.Title>
            {state === null ? null : (
              <div
                className={cx(
                  'grid size-full place-items-center',
                  view === 'full' ? 'p-0' : 'bg-scrim-strong p-7 @max-[600px]:p-0',
                )}
                onClick={(event) => {
                  if (event.target === event.currentTarget) {
                    act({ type: 'close' });
                  }
                }}
              >
                {state.view === 'grid' ? (
                  <GridView
                    state={state}
                    images={images}
                    agentName={agentName}
                    act={act}
                    closeRef={closeRef}
                  />
                ) : (
                  <ImageView
                    state={state}
                    images={images}
                    agentName={agentName}
                    act={act}
                    onJump={jump}
                    idle={idle}
                    closeRef={closeRef}
                  />
                )}
              </div>
            )}
          </RadixDialog.Content>
        </RadixDialog.Portal>
      </RadixDialog.Root>
    </ViewerContext>
  );
};
