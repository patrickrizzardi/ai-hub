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

import type { SessionFile } from '@shared/validation/SessionFile';
import type { SessionImage } from '@shared/validation/SessionImage';

import { cx } from '@/lib/cx';

import type { JumpTarget, MediaItem, MediaSender } from '../../logic/media';
import { lightboxItems, mediaSenderName, mergeMedia } from '../../logic/media';
import type { ViewerAction, ViewerState } from '../../logic/viewer';
import { keyAction, viewerStep, withImage } from '../../logic/viewer';
import { GridView } from './Grid';
import { Lightbox } from './Lightbox';
import { useFullscreenControls } from './useFullscreenControls';
import type { FilesLoad } from './parts';

export interface MediaViewerApi {
  readonly open: (image: SessionImage, from?: HTMLElement) => void;
  readonly openGrid: (from?: HTMLElement) => void;
}

const ViewerContext = createContext<MediaViewerApi | null>(null);

export const useMediaViewer = (): MediaViewerApi | null => useContext(ViewerContext);

const isVideoElement = (target: EventTarget): boolean =>
  (target as { tagName?: string }).tagName === 'VIDEO';

const viewerLabel = (state: ViewerState | null, lightbox: ReadonlyArray<MediaItem>): string => {
  if (state?.view === 'grid') {
    return 'Media in this session';
  }
  const place = state?.index ?? 0;
  return `${lightbox[place]?.kind === 'video' ? 'Video' : 'Image'} ${place + 1} of ${lightbox.length}`;
};

const useReportSeen = (
  state: ViewerState | null,
  lightbox: ReadonlyArray<MediaItem>,
  onSeen: (ids: ReadonlyArray<string>) => void,
): void => {
  const shownId =
    state === null || state.view === 'grid' ? null : (lightbox[state.index]?.id ?? null);
  const gridOpen = state?.view === 'grid';
  useEffect(() => {
    if (gridOpen) {
      onSeen(lightbox.map((item) => item.id));
    } else if (shownId !== null) {
      onSeen([shownId]);
    }
  }, [gridOpen, shownId, lightbox, onSeen]);
};

interface ProviderProps {
  readonly images: ReadonlyArray<SessionImage>;
  readonly files: ReadonlyArray<SessionFile>;
  readonly filesLoad: FilesLoad;
  readonly agentName: string;
  readonly sessionName: (sessionId: string) => string | null;
  readonly onJump: (target: JumpTarget) => void;
  readonly onSeen: (ids: ReadonlyArray<string>) => void;
  readonly children: ReactNode;
}

export const MediaViewerProvider = ({
  images: listed,
  files,
  filesLoad,
  agentName,
  sessionName,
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
  const items = useMemo(() => mergeMedia(images, files), [images, files]);
  const senderName = useCallback(
    (sender: MediaSender): string => mediaSenderName(sender, agentName, sessionName),
    [agentName, sessionName],
  );
  const lightbox = useMemo(() => lightboxItems(items), [items]);
  const [state, setState] = useState<ViewerState | null>(null);
  const content = useRef<HTMLDivElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const count = useRef(lightbox.length);
  count.current = lightbox.length;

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
  const api = useMemo<MediaViewerApi>(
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
    const index = lightbox.findIndex((item) => item.id === id);
    if (index !== -1) {
      pendingOpen.current = null;
      setState(viewerStep(null, { type: 'open', index }, lightbox.length));
    }
  }, [lightbox, openTick]);

  useReportSeen(state, lightbox, onSeen);

  const view = state?.view ?? null;
  const { idle, wake } = useFullscreenControls(view, content, act);

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    if (view === 'full') {
      wake();
    }
    if (
      event.key === 'Escape' ||
      event.altKey ||
      event.ctrlKey ||
      event.metaKey ||
      isVideoElement(event.target)
    ) {
      return;
    }
    const action = keyAction(event.key);
    if (action !== null) {
      event.preventDefault();
      act(action);
    }
  };

  const jump = (target: JumpTarget): void => {
    jumping.current = true;
    act({ type: 'close' });
    onJump(target);
  };

  const label = viewerLabel(state, lightbox);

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
                    items={items}
                    senderName={senderName}
                    act={act}
                    closeRef={closeRef}
                    filesLoad={filesLoad}
                    onFileOpened={(file) => onSeen([file.id])}
                  />
                ) : (
                  <Lightbox
                    state={state}
                    items={items}
                    lightbox={lightbox}
                    senderName={senderName}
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
