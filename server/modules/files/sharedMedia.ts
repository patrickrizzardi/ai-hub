import {
  ARCHIVE_MIMES,
  FILE_MAX_BYTES_OF_KIND,
  VIDEO_MIMES,
  sharedKindOfFileName,
} from '../../../shared/validation/SessionFile';
import { ImageError } from '../images';
import { overLimitSentence } from '../../../shared/utils/overLimitSentence';
import { inspectFile } from './sniff';
import type { InspectedFile } from './sniff';

const IMAGE_EXTENSIONS = [
  'png',
  'jpg',
  'jpeg',
  'gif',
  'webp',
  'svg',
  'bmp',
  'tiff',
  'heic',
  'avif',
];

const refuse = (message: string): ImageError => new ImageError(message, 'invalid');

const extensionOf = (name: string): string => name.slice(name.lastIndexOf('.') + 1).toLowerCase();

const SHARED_UNSUPPORTED_NAME = `Only PDF, Word (.docx), Excel (.xlsx), PowerPoint (.pptx), text, video (.${Object.keys(VIDEO_MIMES).join(', .')}) and archive (.${Object.keys(ARCHIVE_MIMES).join(', .')}) files can be shared.`;

const IMAGE_NAME = 'An image, an animated GIF included, is shared with share_image.';

export const unsupportedSharedName = (name: string): ImageError =>
  refuse(
    IMAGE_EXTENSIONS.includes(extensionOf(name))
      ? `${SHARED_UNSUPPORTED_NAME} ${IMAGE_NAME}`
      : SHARED_UNSUPPORTED_NAME,
  );
export const sharedByteCap = (name: string): number | null => {
  const kind = sharedKindOfFileName(name);
  return kind === null ? null : FILE_MAX_BYTES_OF_KIND[kind];
};

const startsWith = (bytes: Uint8Array, head: ReadonlyArray<number>, at = 0): boolean =>
  head.every((value, offset) => bytes[at + offset] === value);

const ascii = (bytes: Uint8Array, at: number, length: number): string =>
  String.fromCharCode(...bytes.subarray(at, at + length));

interface Box {
  type: string;
  start: number;
  end: number;
}
const boxesIn = function* (bytes: Uint8Array, from: number, to: number): Generator<Box> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let at = from;
  while (at + 8 <= to) {
    let size = view.getUint32(at);
    let header = 8;
    if (size === 1) {
      if (at + 16 > to) return;
      size = Number(view.getBigUint64(at + 8));
      header = 16;
    } else if (size === 0) {
      size = to - at;
    }
    if (size < header || at + size > to) return;
    yield { type: ascii(bytes, at + 4, 4), start: at + header, end: at + size };
    at += size;
  }
};

const childOf = (bytes: Uint8Array, parent: Box, type: string): Box | undefined => {
  for (const box of boxesIn(bytes, parent.start, parent.end)) if (box.type === type) return box;
  return undefined;
};

const MP4_CODECS: Readonly<Record<string, string>> = {
  avc1: 'h264',
  avc3: 'h264',
  hvc1: 'hevc',
  hev1: 'hevc',
  av01: 'av1',
  vp08: 'vp8',
  vp09: 'vp9',
  mp4v: 'mpeg4',
};

const STSD_ENTRIES_AT = 8;
const SAMPLE_ENTRY_FORMAT_AT = 4;
const videoCodecOf = (bytes: Uint8Array, track: Box): string | null => {
  const mdia = childOf(bytes, track, 'mdia');
  const handler = mdia === undefined ? undefined : childOf(bytes, mdia, 'hdlr');
  const HANDLER_TYPE_AT = 8;
  if (
    mdia === undefined ||
    handler === undefined ||
    ascii(bytes, handler.start + HANDLER_TYPE_AT, 4) !== 'vide'
  ) {
    return null;
  }
  const minf = childOf(bytes, mdia, 'minf');
  const stbl = minf === undefined ? undefined : childOf(bytes, minf, 'stbl');
  const stsd = stbl === undefined ? undefined : childOf(bytes, stbl, 'stsd');
  if (stsd === undefined || stsd.end < stsd.start + STSD_ENTRIES_AT + 8) return null;
  const format = ascii(bytes, stsd.start + STSD_ENTRIES_AT + SAMPLE_ENTRY_FORMAT_AT, 4);
  return (
    MP4_CODECS[format] ?? (/^[\x20-\x7e]{4}$/.test(format) ? format.trim().toLowerCase() : null)
  );
};

const inspectMp4 = (bytes: Uint8Array): InspectedFile => {
  const top = [...boxesIn(bytes, 0, bytes.length)];
  const moov = top.find((box) => box.type === 'moov');
  if (moov === undefined) {
    throw refuse(
      'This video is damaged: it has no movie header (moov), so no player can start it.',
    );
  }
  let codec: string | null = null;
  for (const box of boxesIn(bytes, moov.start, moov.end)) {
    if (box.type !== 'trak') continue;
    codec = videoCodecOf(bytes, box);
    if (codec !== null) break;
  }
  const brand = ascii(bytes, 8, 4);
  return {
    kind: 'video',
    mime: brand === 'qt  ' ? VIDEO_MIMES.mov : VIDEO_MIMES.mp4,
    pages: null,
    text: null,
    codec,
  };
};

const EBML_HEAD = [0x1a, 0x45, 0xdf, 0xa3];
const WEBM_DOCTYPE = [0x42, 0x82, 0x84, 0x77, 0x65, 0x62, 0x6d];
const EBML_DOCTYPE_WINDOW = 64;
const WEBM_TRACKS_WINDOW = 64 * 1024;
const WEBM_CODECS: ReadonlyArray<[string, string]> = [
  ['V_VP8', 'vp8'],
  ['V_VP9', 'vp9'],
  ['V_AV1', 'av1'],
  ['V_MPEG4/ISO/AVC', 'h264'],
  ['V_MPEGH/ISO/HEVC', 'hevc'],
];
const CODEC_ID_ELEMENT = 0x86;

const containsDoctypeWebm = (bytes: Uint8Array): boolean => {
  const window = bytes.subarray(0, EBML_DOCTYPE_WINDOW);
  return window.some((_, at) => startsWith(window, WEBM_DOCTYPE, at));
};
const webmCodecOf = (bytes: Uint8Array): string | null => {
  const window = bytes.subarray(0, WEBM_TRACKS_WINDOW);
  for (const [id, family] of WEBM_CODECS) {
    const wanted = [
      CODEC_ID_ELEMENT,
      0x80 + id.length,
      ...[...id].map((char) => char.charCodeAt(0)),
    ];
    if (window.some((_, at) => startsWith(window, wanted, at))) return family;
  }
  return null;
};

const inspectWebm = (bytes: Uint8Array): InspectedFile => {
  if (!containsDoctypeWebm(bytes)) {
    throw refuse('This is not a WebM video (a Matroska file is not taken).');
  }
  return {
    kind: 'video',
    mime: VIDEO_MIMES.webm,
    pages: null,
    text: null,
    codec: webmCodecOf(bytes),
  };
};

const inspectVideo = (bytes: Uint8Array): InspectedFile => {
  if (startsWith(bytes, EBML_HEAD)) return inspectWebm(bytes);
  if (ascii(bytes, 4, 4) === 'ftyp') return inspectMp4(bytes);
  throw refuse('This file is not an MP4, QuickTime or WebM video the hub can read.');
};

const TAR_MAGIC = [0x75, 0x73, 0x74, 0x61, 0x72];
const TAR_MAGIC_AT = 257;

const ARCHIVE_MAGIC: Readonly<Record<keyof typeof ARCHIVE_MIMES, (bytes: Uint8Array) => boolean>> =
  {
    zip: (bytes) =>
      startsWith(bytes, [0x50, 0x4b, 0x03, 0x04]) || startsWith(bytes, [0x50, 0x4b, 0x05, 0x06]),
    gz: (bytes) => startsWith(bytes, [0x1f, 0x8b]),
    tgz: (bytes) => startsWith(bytes, [0x1f, 0x8b]),
    bz2: (bytes) => startsWith(bytes, [0x42, 0x5a, 0x68]),
    xz: (bytes) => startsWith(bytes, [0xfd, 0x37, 0x7a, 0x58, 0x5a, 0x00]),
    '7z': (bytes) => startsWith(bytes, [0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c]),
    tar: (bytes) => startsWith(bytes, TAR_MAGIC, TAR_MAGIC_AT),
  };

const inspectArchive = (name: string, bytes: Uint8Array): InspectedFile => {
  const extension = extensionOf(name) as keyof typeof ARCHIVE_MIMES;
  if (!ARCHIVE_MAGIC[extension](bytes)) {
    throw refuse(`This file is not a .${extension} archive: its bytes are another format.`);
  }
  return { kind: 'archive', mime: ARCHIVE_MIMES[extension], pages: null, text: null, codec: null };
};

export const inspectSharedFile = async (
  name: string,
  bytes: Uint8Array,
): Promise<InspectedFile> => {
  const kind = sharedKindOfFileName(name);
  if (kind === null) throw unsupportedSharedName(name);
  if (bytes.length === 0) throw refuse('This file is empty.');
  const cap = FILE_MAX_BYTES_OF_KIND[kind];
  if (bytes.length > cap) throw refuse(overLimitSentence(bytes.length, cap));
  if (kind === 'video') return inspectVideo(bytes);
  if (kind === 'archive') return inspectArchive(name, bytes);
  return inspectFile(name, bytes);
};
