import type { SessionImage } from '@shared/validation/SessionImage';

import { assertNever } from '@/lib/assertNever';

/*
 * The session's one image viewer (docs/mockups/chat-images.html): the lightbox an inline image
 * opens, full screen, and the grid of every image that the header's Images button opens. The
 * lightbox steps through every image of the session in the order they were posted, so it is also
 * the grid's viewer. Pure: the dialog feeds it clicks and keys.
 */

export type ImageFilter = 'all' | 'you' | 'agents';

export interface ViewerState {
  readonly view: 'lightbox' | 'full' | 'grid';
  /** The image shown, as its place among every image of the session. */
  readonly index: number;
  readonly filter: ImageFilter;
  /** The lightbox was opened from the grid, so Escape goes back to it rather than closing. */
  readonly fromGrid: boolean;
}

export type ViewerAction =
  | { readonly type: 'open'; readonly index: number }
  | { readonly type: 'grid' }
  | { readonly type: 'step'; readonly by: -1 | 1 }
  | { readonly type: 'filter'; readonly filter: ImageFilter }
  | { readonly type: 'full' }
  /** The browser left full screen on its own (its Esc, a swipe): back to the lightbox. */
  | { readonly type: 'leftFull' }
  | { readonly type: 'escape' }
  | { readonly type: 'close' };

export const gridState: ViewerState = { view: 'grid', index: 0, filter: 'all', fromGrid: false };

/** Back a level: full screen to the lightbox, a lightbox opened from the grid to the grid, else closed. */
const escaped = (state: ViewerState): ViewerState | null => {
  if (state.view === 'full') {
    return { ...state, view: 'lightbox' };
  }
  if (state.view === 'lightbox' && state.fromGrid) {
    return { ...state, view: 'grid', fromGrid: false };
  }
  return null;
};

const opened = (state: ViewerState | null, index: number): ViewerState =>
  state === null
    ? { view: 'lightbox', index, filter: 'all', fromGrid: false }
    : { ...state, view: 'lightbox', index, fromGrid: state.view === 'grid' || state.fromGrid };

/** One image on or back, held within the session's images; the grid has no current image. */
const stepped = (state: ViewerState, by: -1 | 1, last: number): ViewerState => {
  if (state.view === 'grid') {
    return state;
  }
  const index = Math.min(last, Math.max(0, state.index + by));
  return index === state.index ? state : { ...state, index };
};

/** Where the viewer goes on an action, for a session of `count` images; null is closed. */
export const viewerStep = (
  state: ViewerState | null,
  action: ViewerAction,
  count: number,
): ViewerState | null => {
  const last = Math.max(0, count - 1);
  switch (action.type) {
    case 'open':
      return opened(state, Math.min(last, Math.max(0, action.index)));
    case 'grid':
      return { ...(state ?? gridState), view: 'grid', fromGrid: false };
    case 'step':
      return state === null ? null : stepped(state, action.by, last);
    case 'filter':
      return state === null ? null : { ...state, filter: action.filter };
    case 'full':
      return state === null || state.view === 'grid'
        ? state
        : { ...state, view: state.view === 'full' ? 'lightbox' : 'full' };
    case 'leftFull':
      return state?.view === 'full' ? { ...state, view: 'lightbox' } : state;
    case 'escape':
      return state === null ? null : escaped(state);
    case 'close':
      return null;
    default:
      return assertNever(action);
  }
};

/** What a key does in the viewer; null for a key it leaves to the page. */
export const keyAction = (key: string): ViewerAction | null => {
  switch (key) {
    case 'ArrowLeft':
      return { type: 'step', by: -1 };
    case 'ArrowRight':
      return { type: 'step', by: 1 };
    case 'f':
    case 'F':
      return { type: 'full' };
    case 'g':
    case 'G':
      return { type: 'grid' };
    case 'Escape':
      return { type: 'escape' };
    default:
      return null;
  }
};

export interface ImageGroup {
  readonly key: string;
  readonly source: SessionImage['source'];
  /** The sending agent of a forward's group; null for any other. */
  readonly forwardedByAgentName: string | null;
  readonly createdAt: string;
  /** Each image with its place among every image of the session, which the viewer opens at. */
  readonly images: ReadonlyArray<{ readonly image: SessionImage; readonly index: number }>;
}

/** Who an image is from: the session's own agent's name for its image, the sender's for a forward. */
export const imageSenderName = (image: SessionImage, agentName: string): string =>
  image.source === 'forward' ? (image.forwardedByAgentName ?? 'Agent') : agentName;

/** Who a group's images are from, as `imageSenderName` says for one image. */
export const groupSenderName = (group: ImageGroup, agentName: string): string =>
  group.source === 'forward' ? (group.forwardedByAgentName ?? 'Agent') : agentName;

const sameMinute = (a: string, b: string): boolean =>
  Math.floor(Date.parse(a) / 60_000) === Math.floor(Date.parse(b) / 60_000);

/**
 * The grid's groups, oldest first: the images that `filter` keeps, a run of images from one
 * sender that came with one message, or within one minute (an agent shares each with its own call),
 * as one group under one heading.
 */
export const groupImages = (
  images: ReadonlyArray<SessionImage>,
  filter: ImageFilter,
): Array<ImageGroup> => {
  const groups: Array<ImageGroup> = [];
  let previous: SessionImage | null = null;
  for (const [index, image] of images.entries()) {
    const kept =
      filter === 'all' || (filter === 'you' ? image.source === 'user' : image.source !== 'user');
    if (!kept) {
      previous = null;
      continue;
    }
    const group = groups.at(-1);
    const together =
      previous !== null &&
      previous.source === image.source &&
      previous.forwardedByAgentName === image.forwardedByAgentName &&
      ((image.messageId !== null && previous.messageId === image.messageId) ||
        sameMinute(previous.createdAt, image.createdAt));
    if (together && group !== undefined) {
      groups[groups.length - 1] = { ...group, images: [...group.images, { image, index }] };
    } else {
      groups.push({
        key: image.id,
        source: image.source,
        forwardedByAgentName: image.forwardedByAgentName,
        createdAt: image.createdAt,
        images: [{ image, index }],
      });
    }
    previous = image;
  }
  return groups;
};

const isBefore = (image: SessionImage, other: SessionImage): boolean =>
  image.createdAt === other.createdAt ? image.id < other.id : image.createdAt < other.createdAt;

/** The images held, with `fresh` put in by id: one already held is replaced, a new one goes in its place by time. */
export const withImage = (
  images: ReadonlyArray<SessionImage>,
  fresh: SessionImage,
): Array<SessionImage> => {
  if (images.some((image) => image.id === fresh.id)) {
    return images.map((image) => (image.id === fresh.id ? fresh : image));
  }
  const after = images.findIndex((image) => isBefore(fresh, image));
  return after === -1
    ? [...images, fresh]
    : [...images.slice(0, after), fresh, ...images.slice(after)];
};
