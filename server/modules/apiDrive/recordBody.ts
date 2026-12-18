import type { RecordedBody } from '../../../shared/validation/ApiExchanges';
import type { Scrubber } from './redact';

const BINARY_TYPE = /^(image|audio|video|font)\/|octet-stream|zip|pdf|protobuf|wasm/i;

const cutChars = (text: string, max: number): string => {
  if (text.length <= max) return text;
  const cut = text.slice(0, max);
  const last = cut.charCodeAt(cut.length - 1);
  return last >= 0xd800 && last <= 0xdbff ? cut.slice(0, -1) : cut;
};

const decodedOrNull = (bytes: Uint8Array, strict: boolean): string | null => {
  try {
    const text = new TextDecoder('utf-8', { fatal: strict }).decode(bytes);
    return text.includes('\0') ? null : text;
  } catch {
    return null;
  }
};

export const recordedBody = ({
  bytes,
  totalBytes,
  alreadyCut,
  contentType,
  scrubber,
  maxChars,
}: {
  bytes: Uint8Array;
  totalBytes: number;
  alreadyCut: boolean;
  contentType: string | null;
  scrubber: Scrubber;
  maxChars: number;
}): RecordedBody => {
  const decoded =
    contentType !== null && BINARY_TYPE.test(contentType)
      ? null
      : decodedOrNull(bytes, !alreadyCut);
  if (decoded === null) {
    return {
      text: `(binary, ${totalBytes} bytes)`,
      bytes: totalBytes,
      truncated: false,
      binary: true,
    };
  }
  const scrubbed = scrubber.body(decoded);
  const text = cutChars(scrubbed, maxChars);
  return {
    text,
    bytes: totalBytes,
    truncated: alreadyCut || text.length < scrubbed.length,
    binary: false,
  };
};
