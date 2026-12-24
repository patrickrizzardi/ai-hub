import * as RadixDialog from '@radix-ui/react-dialog';
import type { KeyboardEvent, ReactElement, ReactNode } from 'react';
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

import { cx } from '@/lib/cx';

import type { ViewerAction, ViewerState } from '../../logic/viewer';
import { keyAction, viewerStep, withImage } from '../../logic/viewer';
import { GridView } from './Grid';
import { ImageView } from './Lightbox';

export interface ImageViewerApi {
  readonly open: (image: SessionImage, from?: HTMLElement) => void;
  readonly openGrid: (from?: HTMLElement) => void;
}

const ViewerContext = createContext<ImageViewerApi | null>(null);

export const useImageViewer = (): ImageViewerApi | null => useContext(ViewerContext);

const fullscreenNow = (): Element | null =>
  (document as { fullscreenElement?: Element | null }).fullscreenElement ?? null;

const idleAfterMs = 2_000;

interface ProviderProps {
  readonly images: ReadonlyArray<SessionImage>;
  readonly agentName: string;
  readonly onJump: (image: SessionImage) => void;
  readonly onSeen: (ids: ReadonlyArray<string>) => void;
  readonly children: ReactNode;
}

export const ImageViewerProvider = ({
  images: listed,
  agentName,
  onJump,
  onSeen,
  children,
}: ProviderProps): ReactElement => {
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

  const pendingOpen = useRef<string | null>(null);
  const [openTick, setOpenTick] = useState(0);
  const jumping = useRef(false);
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

  const shownId =
    state === null || state.view === 'grid' ? null : (images[state.index]?.id ?? null);
  useEffect(() => {
    if (state?.view === 'grid') {
      onSeen(images.map((image) => image.id));
    } else if (shownId !== null) {
      onSeen([shownId]);
    }
  }, [state?.view, shownId, images, onSeen]);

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
              if (jumping.current) {
                jumping.current = false;
              } else if (back?.isConnected === true) {
                back.focus({ preventScroll: true });
              }
            }}
            onEscapeKeyDown={(event) => {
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
