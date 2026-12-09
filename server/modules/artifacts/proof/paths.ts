import { isAbsolute, join, resolve } from 'node:path';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const proofDataRoot = (): string => {
  const root = resolve(Bun.env['PROOF_DATA_ROOT'] ?? '/proof-data');
  if (!isAbsolute(root) || root === '/') {
    throw new Error('PROOF_DATA_ROOT must be an absolute path other than the filesystem root');
  }
  return root;
};

export const mediaDirectory = (): string => join(proofDataRoot(), 'media');

export const tempDirectory = (): string => join(proofDataRoot(), 'tmp');

export const isMediaId = (candidate: string): boolean => UUID.test(candidate);

export const mediaPath = (mediaId: string): string => {
  if (!isMediaId(mediaId)) throw new Error(`${mediaId} is not a media id`);
  return join(mediaDirectory(), mediaId.toLowerCase());
};
