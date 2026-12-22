type ShareAccess = 'public' | 'email';

type ShareVersionMode = 'latest' | 'pinned';

export type ShareMarksSetting = 'hidden' | 'read' | 'write';

const MARK_SHAPE_TYPES = ['circle', 'arrow', 'freehand', 'pin'] as const;
type MarkShapeType = (typeof MARK_SHAPE_TYPES)[number];

export interface MarkPoint {
  x: number;
  y: number;
}

export interface MarkShape {
  type: MarkShapeType;
  points: Array<MarkPoint>;
  anchor?: MarkPoint | undefined;
}

interface SnapshotMark {
  frameId: string;
  number: number;
  shape: MarkShape;
  comment: string;
  elementSelector?: string | null | undefined;
  elementSnippet?: string | null | undefined;
}

export interface OutsideOverride {
  submissionId: string;
  deleted: boolean;
  comment: string;
  shape: MarkShape;
  editedAt: string | null;
  editedByOwner: boolean;
  asOf: string;
}

export interface SnapshotMarks {
  setting: ShareMarksSetting;
  items: Array<SnapshotMark>;
  outside?: Array<OutsideOverride>;
  outsideNumbers?: Record<string, number>;
}

export interface SnapshotFrame {
  frameId: string | null;
  label: string;
  contentSecurityPolicy: string;
  html: string;
}

export interface ShareSnapshot {
  format: 1;
  linkId: string;
  access: ShareAccess;
  emails: Array<string>;
  expiresAt: string | null;
  title: string;
  artifactVersion: number;
  versionMode: ShareVersionMode | null;
  frames: Array<SnapshotFrame>;
  marks: SnapshotMarks;
  publishedAt?: string | null;
}

export const LINK_ID_PATTERN = /^[A-Za-z0-9_-]{22}$/u;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const isStringArray = (value: unknown): value is Array<string> =>
  Array.isArray(value) && value.every((entry) => typeof entry === 'string');

const isFrameText = (value: Record<string, unknown>): boolean =>
  typeof value['label'] === 'string' &&
  typeof value['contentSecurityPolicy'] === 'string' &&
  typeof value['html'] === 'string';

const isPoint = (value: unknown): value is MarkPoint =>
  isRecord(value) && Number.isFinite(value['x']) && Number.isFinite(value['y']);

export const isMarkShape = (value: unknown): value is MarkShape =>
  isRecord(value) &&
  MARK_SHAPE_TYPES.some((type) => type === value['type']) &&
  Array.isArray(value['points']) &&
  value['points'].length >= 1 &&
  value['points'].every(isPoint) &&
  (value['anchor'] === undefined || isPoint(value['anchor']));

const isOptionalText = (value: unknown): boolean =>
  value === undefined || value === null || typeof value === 'string';

const isSnapshotMark = (value: unknown): value is SnapshotMark =>
  isRecord(value) &&
  typeof value['frameId'] === 'string' &&
  typeof value['number'] === 'number' &&
  isMarkShape(value['shape']) &&
  typeof value['comment'] === 'string' &&
  isOptionalText(value['elementSelector']) &&
  isOptionalText(value['elementSnippet']);

const isOutsideOverride = (value: unknown): value is OutsideOverride =>
  isRecord(value) &&
  typeof value['submissionId'] === 'string' &&
  typeof value['deleted'] === 'boolean' &&
  typeof value['comment'] === 'string' &&
  isMarkShape(value['shape']) &&
  (value['editedAt'] === null || typeof value['editedAt'] === 'string') &&
  typeof value['editedByOwner'] === 'boolean' &&
  typeof value['asOf'] === 'string' &&
  !Number.isNaN(Date.parse(value['asOf']));

const isOutsideNumbers = (value: unknown): value is Record<string, number> =>
  isRecord(value) &&
  Object.values(value).every((number) => typeof number === 'number' && Number.isInteger(number));

const frameOf = (value: unknown): SnapshotFrame | null => {
  if (!isRecord(value) || !isFrameText(value)) return null;
  const { frameId } = value;
  if (frameId !== undefined && frameId !== null && typeof frameId !== 'string') return null;
  return {
    frameId: frameId ?? null,
    label: String(value['label']),
    contentSecurityPolicy: String(value['contentSecurityPolicy']),
    html: String(value['html']),
  };
};

const marksOf = (value: unknown): SnapshotMarks | null => {
  if (value === undefined) return { setting: 'hidden', items: [] };
  if (
    !isRecord(value) ||
    (value['setting'] !== 'hidden' &&
      value['setting'] !== 'read' &&
      value['setting'] !== 'write') ||
    !Array.isArray(value['items']) ||
    !value['items'].every(isSnapshotMark) ||
    (value['outside'] !== undefined &&
      !(Array.isArray(value['outside']) && value['outside'].every(isOutsideOverride))) ||
    (value['outsideNumbers'] !== undefined && !isOutsideNumbers(value['outsideNumbers']))
  ) {
    return null;
  }
  return {
    setting: value['setting'],
    items: value['items'],
    ...(value['outside'] === undefined ? {} : { outside: value['outside'] }),
    ...(value['outsideNumbers'] === undefined ? {} : { outsideNumbers: value['outsideNumbers'] }),
  };
};

const versionModeOf = (value: unknown): ShareVersionMode | null | undefined => {
  if (value === undefined || value === null) return null;
  return value === 'latest' || value === 'pinned' ? value : undefined;
};

export const parseSnapshot = (text: string): ShareSnapshot | null => {
  let value: unknown = null;
  try {
    value = JSON.parse(text);
  } catch {
    return null;
  }
  if (
    !isRecord(value) ||
    value['format'] !== 1 ||
    typeof value['linkId'] !== 'string' ||
    (value['access'] !== 'public' && value['access'] !== 'email') ||
    !isStringArray(value['emails']) ||
    (value['expiresAt'] !== null && typeof value['expiresAt'] !== 'string') ||
    typeof value['title'] !== 'string' ||
    typeof value['artifactVersion'] !== 'number' ||
    !Array.isArray(value['frames'])
  ) {
    return null;
  }
  const versionMode = versionModeOf(value['versionMode']);
  const frames = value['frames'].map(frameOf);
  const marks = marksOf(value['marks']);
  if (marks === null || versionMode === undefined || frames.some((frame) => frame === null)) {
    return null;
  }
  return {
    format: 1,
    linkId: value['linkId'],
    access: value['access'],
    emails: value['emails'],
    expiresAt: value['expiresAt'],
    title: value['title'],
    artifactVersion: value['artifactVersion'],
    versionMode,
    frames: frames as Array<SnapshotFrame>,
    marks,
    publishedAt: typeof value['publishedAt'] === 'string' ? value['publishedAt'] : null,
  };
};

export const snapshotFileName = (linkId: string): string => `${linkId}.json`;
