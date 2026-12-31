import { plural } from '@/lib/words';
import type { SessionFile } from '@shared/validation/SessionFile';

import { pad } from '@/lib/duration';

import type { ToolCall } from './tools';
import { formatBytes } from './upload';

const SHARE_TOOLS: ReadonlySet<string> = new Set(['mcp__hub__share_image', 'mcp__hub__share_file']);

const REFUSED_PREFIX = 'Share refused: ';
const NAME_FROM_REASON = ' · ';
const LIMIT_SENTENCE = 'The limit is';

export interface ShareRefusal {
  readonly name: string;
  readonly reason: string;
  readonly overLimit: boolean;
}

export const shareRefusal = (call: ToolCall): ShareRefusal | null => {
  if (!SHARE_TOOLS.has(call.name) || call.result === null || call.result.ok) {
    return null;
  }
  const { output } = call.result;
  if (!output.startsWith(REFUSED_PREFIX)) {
    return null;
  }
  const told = output.slice(REFUSED_PREFIX.length);
  const split = told.indexOf(NAME_FROM_REASON);
  if (split <= 0) {
    return null;
  }
  const reason = told.slice(split + NAME_FROM_REASON.length).trim();
  return {
    name: told.slice(0, split),
    reason,
    overLimit: reason.includes(LIMIT_SENTENCE),
  };
};

export const clockOfSeconds = (seconds: number): string => {
  const whole = Math.max(0, Math.round(seconds));
  const rest = pad(whole % 60);
  return whole >= 3600
    ? `${Math.floor(whole / 3600)}:${pad(Math.floor((whole % 3600) / 60))}:${rest}`
    : `${Math.floor(whole / 60)}:${rest}`;
};

const VIDEO_FORMATS: Readonly<Record<string, string>> = {
  'video/mp4': 'MP4',
  'video/quicktime': 'MOV',
  'video/webm': 'WebM',
};

const CODEC_WORDS: Readonly<Record<string, string>> = {
  h264: 'H.264',
  hevc: 'HEVC',
  vp8: 'VP8',
  vp9: 'VP9',
  av1: 'AV1',
};

const codecWords = (codec: string | null): string | null =>
  codec === null ? null : (CODEC_WORDS[codec] ?? codec.toUpperCase());

const videoDetails = (file: Pick<SessionFile, 'mime' | 'bytes'>): string =>
  [VIDEO_FORMATS[file.mime] ?? 'Video', formatBytes(file.bytes)].join(' · ');

export const videoCaption = (file: Pick<SessionFile, 'mime' | 'bytes' | 'path' | 'name'>): string =>
  [file.path ?? file.name, videoDetails(file)].join(' · ');

export const cannotPlayWords = (file: Pick<SessionFile, 'name' | 'codec'>): string => {
  const codec = codecWords(file.codec);
  return `This browser can't play ${file.name}${codec === null ? '' : ` (${codec})`}.`;
};

export const pdfCaption = (file: Pick<SessionFile, 'bytes' | 'pages'>): string =>
  [
    'PDF',
    ...(file.pages === null ? [] : [plural(file.pages, 'page')]),
    formatBytes(file.bytes),
  ].join(' · ');
