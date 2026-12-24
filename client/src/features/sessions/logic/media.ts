import type { SessionFile } from '@shared/validation/SessionFile';
import type { SessionImage } from '@shared/validation/SessionImage';

export type KindFilter = 'all' | 'image' | 'video' | 'file';
export type FromFilter = 'all' | 'you' | 'agents';

interface MediaBase {
  readonly id: string;
  readonly sessionId: string;
  readonly createdAt: string;
  readonly source: SessionImage['source'];
  readonly forwardedByAgentName: string | null;
  readonly messageId: string | null;
}

export type MediaItem =
  | (MediaBase & { readonly kind: 'image'; readonly image: SessionImage })
  | (MediaBase & { readonly kind: 'video' | 'file'; readonly file: SessionFile });

export interface PlacedMedia {
  readonly item: MediaItem;
  readonly lightboxIndex: number | null;
}

export interface MediaGroup {
  readonly key: string;
  readonly sessionId: string;
  readonly source: MediaItem['source'];
  readonly forwardedByAgentName: string | null;
  readonly createdAt: string;
  readonly items: ReadonlyArray<PlacedMedia>;
}

export const kindFilters: ReadonlyArray<{ readonly value: KindFilter; readonly label: string }> = [
  { value: 'all', label: 'All' },
  { value: 'image', label: 'Images' },
  { value: 'video', label: 'Video' },
  { value: 'file', label: 'Files' },
];

const kindNouns: Readonly<Record<KindFilter, string>> = {
  all: 'media',
  image: 'images',
  video: 'videos',
  file: 'files',
};

const mediaOfImage = (image: SessionImage): MediaItem => ({
  kind: 'image',
  id: image.id,
  sessionId: image.sessionId,
  createdAt: image.createdAt,
  source: image.source,
  forwardedByAgentName: image.forwardedByAgentName,
  messageId: image.messageId,
  image,
});

const mediaOfFile = (file: SessionFile): MediaItem => ({
  kind: file.kind === 'video' ? 'video' : 'file',
  id: file.id,
  sessionId: file.sessionId,
  createdAt: file.createdAt,
  source: file.source,
  forwardedByAgentName: file.forwardedByAgentName,
  messageId: file.messageId,
  file,
});

const isBefore = (item: MediaItem, other: MediaItem): boolean =>
  item.createdAt === other.createdAt ? item.id < other.id : item.createdAt < other.createdAt;

export const mergeMedia = (
  images: ReadonlyArray<SessionImage>,
  files: ReadonlyArray<SessionFile>,
): Array<MediaItem> =>
  [...images.map(mediaOfImage), ...files.map(mediaOfFile)].sort((item, other) => {
    if (isBefore(item, other)) {
      return -1;
    }
    return isBefore(other, item) ? 1 : 0;
  });

export const lightboxItems = (items: ReadonlyArray<MediaItem>): Array<MediaItem> =>
  items.filter((item) => item.kind !== 'file');

const matchesFrom = (item: MediaItem, from: FromFilter): boolean =>
  from === 'all' || (from === 'you' ? item.source === 'user' : item.source !== 'user');

const matchesKind = (item: MediaItem, kind: KindFilter): boolean =>
  kind === 'all' || item.kind === kind;

export const kindCounts = (
  items: ReadonlyArray<MediaItem>,
  from: FromFilter,
): Record<KindFilter, number> => {
  const counts: Record<KindFilter, number> = { all: 0, image: 0, video: 0, file: 0 };
  for (const item of items) {
    if (matchesFrom(item, from)) {
      counts.all += 1;
      counts[item.kind] += 1;
    }
  }
  return counts;
};

const sameMinute = (a: string, b: string): boolean =>
  Math.floor(Date.parse(a) / 60_000) === Math.floor(Date.parse(b) / 60_000);

const belongTogether = (previous: MediaItem, item: MediaItem): boolean =>
  previous.source === item.source &&
  previous.sessionId === item.sessionId &&
  previous.forwardedByAgentName === item.forwardedByAgentName &&
  ((item.messageId !== null && previous.messageId === item.messageId) ||
    sameMinute(previous.createdAt, item.createdAt));

export const groupMedia = (
  items: ReadonlyArray<MediaItem>,
  kind: KindFilter,
  from: FromFilter,
): Array<MediaGroup> => {
  const lightboxPlaces = new Map(lightboxItems(items).map((item, place) => [item.id, place]));
  const groups: Array<MediaGroup> = [];
  let previous: MediaItem | null = null;
  for (const item of items) {
    if (!matchesFrom(item, from) || !matchesKind(item, kind)) {
      previous = null;
      continue;
    }
    const placed: PlacedMedia = { item, lightboxIndex: lightboxPlaces.get(item.id) ?? null };
    const group = groups.at(-1);
    if (previous !== null && group !== undefined && belongTogether(previous, item)) {
      groups[groups.length - 1] = { ...group, items: [...group.items, placed] };
    } else {
      groups.push({
        key: item.id,
        sessionId: item.sessionId,
        source: item.source,
        forwardedByAgentName: item.forwardedByAgentName,
        createdAt: item.createdAt,
        items: [placed],
      });
    }
    previous = item;
  }
  return groups;
};

export type MediaSender = Pick<MediaItem, 'source' | 'forwardedByAgentName' | 'sessionId'>;

export const mediaSenderName = (
  sender: MediaSender,
  agentName: string,
  nameOfSession: (sessionId: string) => string | null,
): string =>
  sender.source === 'forward'
    ? (sender.forwardedByAgentName ?? 'Agent')
    : (nameOfSession(sender.sessionId) ?? agentName);

export const emptyWords = (kind: KindFilter, from: FromFilter): string => {
  const noun = kindNouns[kind];
  if (from === 'you') {
    return `No ${noun} from you in this session.`;
  }
  return from === 'agents'
    ? `No ${noun} from agents in this session.`
    : `No ${noun} in this session yet.`;
};

export const showEveryoneWords = (kind: KindFilter): string =>
  `Show ${kindNouns[kind]} from everyone`;

export type JumpTarget = Pick<MediaItem, 'id'>;
