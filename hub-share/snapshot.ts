export type ShareAccess = 'public' | 'email';

export interface SnapshotFrame {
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
  frames: Array<SnapshotFrame>;
}

export const LINK_ID_PATTERN = /^[A-Za-z0-9_-]{22}$/u;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const isStringArray = (value: unknown): value is Array<string> =>
  Array.isArray(value) && value.every((entry) => typeof entry === 'string');

const isFrame = (value: unknown): value is SnapshotFrame =>
  isRecord(value) &&
  typeof value['label'] === 'string' &&
  typeof value['contentSecurityPolicy'] === 'string' &&
  typeof value['html'] === 'string';

export const parseSnapshot = (text: string): ShareSnapshot | null => {
  let value: unknown;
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
    !Array.isArray(value['frames']) ||
    !value['frames'].every(isFrame)
  ) {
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
    frames: value['frames'],
  };
};

export const snapshotFileName = (linkId: string): string => `${linkId}.json`;
