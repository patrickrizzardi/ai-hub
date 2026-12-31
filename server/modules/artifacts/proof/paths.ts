import { isAbsolute, join, resolve } from 'node:path';
import { UUID_PATTERN } from '../../../../shared/utils/patterns';

const UUID = UUID_PATTERN;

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
