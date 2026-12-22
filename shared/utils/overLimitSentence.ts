const KIB = 1024;
const MIB = 1024 * 1024;
const WHOLE_MB_FROM = 100;

const trimmed = (value: number): string => String(Number(value.toFixed(1)));

const sizeWords = (bytes: number): string => {
  if (bytes < MIB) return `${Math.ceil(bytes / KIB)} KB`;
  const megabytes = bytes / MIB;
  return megabytes >= WHOLE_MB_FROM
    ? `${Math.ceil(megabytes)} MB`
    : `${trimmed(Math.ceil(megabytes * 10) / 10)} MB`;
};

const limitWords = (bytes: number): string =>
  bytes < MIB ? `${trimmed(bytes / KIB)} KB` : `${trimmed(bytes / MIB)} MB`;

export const overLimitSentence = (bytes: number, limitBytes: number): string =>
  `${sizeWords(bytes)}. The limit is ${limitWords(limitBytes)}.`;
