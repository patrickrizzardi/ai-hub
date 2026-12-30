import type { SessionImage } from '@shared/validation/SessionImage';

import { assertNever } from '@/lib/assertNever';
import { clamp } from '@/lib/clamp';

import type { FromFilter, KindFilter } from './media';

/*
 * The session's one image viewer (docs/mockups/chat-images.html): the lightbox an inline image
 * opens, full screen, and the grid of every image that the header's Media button opens. The
 * lightbox steps through every image of the session in the order they were posted, so it is also
 * the grid's viewer. Pure: the dialog feeds it clicks and keys.
 */

export interface ViewerState {
  readonly view: 'lightbox' | 'full' | 'grid';
  /** The image shown, as its place among every image of the session. */
  readonly index: number;
  readonly filter: FromFilter;
  readonly kind: KindFilter;
  /** The lightbox was opened from the grid, so Escape goes back to it rather than closing. */
  readonly fromGrid: boolean;
}

export type ViewerAction =
  | { readonly type: 'open'; readonly index: number }
  | { readonly type: 'grid' }
  | { readonly type: 'step'; readonly by: -1 | 1 }
  | { readonly type: 'filter'; readonly filter: FromFilter }
  | { readonly type: 'kind'; readonly kind: KindFilter }
  | { readonly type: 'full' }
  /** The browser left full screen on its own (its Esc, a swipe): back to the lightbox. */
  | { readonly type: 'leftFull' }
  | { readonly type: 'escape' }
  | { readonly type: 'close' };

export const gridState: ViewerState = {
  view: 'grid',
  index: 0,
  filter: 'all',
  kind: 'all',
  fromGrid: false,
};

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
    ? { view: 'lightbox', index, filter: 'all', kind: 'all', fromGrid: false }
    : { ...state, view: 'lightbox', index, fromGrid: state.view === 'grid' || state.fromGrid };

/** One image on or back, held within the session's images; the grid has no current image. */
const stepped = (state: ViewerState, by: -1 | 1, last: number): ViewerState => {
  if (state.view === 'grid') {
    return state;
  }
  const index = clamp(state.index + by, 0, last);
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
      return opened(state, clamp(action.index, 0, last));
    case 'grid':
      return { ...(state ?? gridState), view: 'grid', fromGrid: false };
    case 'step':
      return state === null ? null : stepped(state, action.by, last);
    case 'filter':
      return state === null ? null : { ...state, filter: action.filter };
    case 'kind':
      return state === null ? null : { ...state, kind: action.kind };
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
