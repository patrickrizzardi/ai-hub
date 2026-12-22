import { zipSync } from 'fflate';

const ascii = (text: string): Array<number> => [...text].map((char) => char.charCodeAt(0));

const uint32 = (value: number): Array<number> => {
  const view = new DataView(new ArrayBuffer(4));
  view.setUint32(0, value);
  return [...new Uint8Array(view.buffer)];
};

const box = (type: string, ...content: Array<Array<number>>): Array<number> => {
  const body = content.flat();
  return [...uint32(8 + body.length), ...ascii(type), ...body];
};

const MEGABYTE = 1024 * 1024;

export const mp4Bytes = (
  options: { format?: string; brand?: string; totalBytes?: number; withMoov?: boolean } = {},
): Uint8Array<ArrayBuffer> => {
  const { format = 'avc1', brand = 'isom', totalBytes = 400, withMoov = true } = options;
  const ftyp = box('ftyp', ascii(brand), uint32(0), ascii(brand));
  const handler = box(
    'hdlr',
    uint32(0),
    uint32(0),
    ascii('vide'),
    new Array<number>(12).fill(0),
    [0],
  );
  const sampleEntry = [...uint32(16), ...ascii(format), ...new Array<number>(8).fill(0)];
  const stsd = box('stsd', uint32(0), uint32(1), sampleEntry);
  const track = box('trak', box('mdia', handler, box('minf', box('stbl', stsd))));
  const moov = withMoov ? box('moov', box('mvhd', new Array<number>(100).fill(0)), track) : [];
  const mdatHeader = 8;
  const padding = totalBytes - ftyp.length - moov.length - mdatHeader;
  if (padding < 0) {
    throw new Error(`an MP4 needs at least ${ftyp.length + moov.length + mdatHeader} bytes`);
  }
  const out = new Uint8Array(totalBytes);
  out.set([...ftyp, ...moov, ...uint32(mdatHeader + padding), ...ascii('mdat')]);
  for (let at = totalBytes - padding; at < totalBytes; at += 1) out[at] = (at * 7) % 251;
  return out;
};
export const webmBytes = (
  options: { codecId?: string; docType?: string; padding?: number } = {},
): Uint8Array => {
  const { codecId = 'V_VP9', docType = 'webm', padding = 64 } = options;
  const ebml = [
    0x1a,
    0x45,
    0xdf,
    0xa3,
    0x80 + 3 + docType.length,
    0x42,
    0x82,
    0x80 + docType.length,
    ...ascii(docType),
  ];
  const codec = [0x86, 0x80 + codecId.length, ...ascii(codecId)];
  const tracks = [0x16, 0x54, 0xae, 0x6b, 0x80 + codec.length, ...codec];
  return Uint8Array.from([
    ...ebml,
    ...tracks,
    ...Array.from({ length: padding }, (_, at) => (at * 13) % 251),
  ]);
};

export const animatedGifBytes = (frames: number): Uint8Array<ArrayBuffer> => {
  const header = [...ascii('GIF89a'), 1, 0, 1, 0, 0x80, 0, 0, 0, 0, 0, 0xff, 0xff, 0xff];
  const loop = [0x21, 0xff, 0x0b, ...ascii('NETSCAPE2.0'), 3, 1, 0, 0, 0];
  const frame = [0x21, 0xf9, 4, 0, 10, 0, 0, 0, 0x2c, 0, 0, 0, 0, 1, 0, 1, 0, 0, 2, 1, 0x4c, 0];
  return Uint8Array.from([
    ...header,
    ...loop,
    ...Array.from({ length: frames }, () => frame).flat(),
    0x3b,
  ]);
};
export const zipBytes = (): Uint8Array<ArrayBuffer> =>
  new Uint8Array(zipSync({ 'notes.txt': Uint8Array.from(ascii('hello')) }));

export const FIFTY_MEBIBYTES = 50 * MEGABYTE;
