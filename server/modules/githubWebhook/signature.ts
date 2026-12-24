import { createHmac, timingSafeEqual } from 'node:crypto';

const SIGNATURE_PATTERN = /^sha256=([0-9a-f]{64})$/;

export const signatureMatches = (
  secret: string,
  rawBody: Buffer | string,
  signatureHeader: string | undefined,
): boolean => {
  const given = SIGNATURE_PATTERN.exec(signatureHeader ?? '')?.[1];
  if (given === undefined) return false;
  const expected = createHmac('sha256', secret).update(rawBody).digest();
  return timingSafeEqual(expected, Buffer.from(given, 'hex'));
};

export const signatureOf = (secret: string, rawBody: Buffer | string): string =>
  `sha256=${createHmac('sha256', secret).update(rawBody).digest('hex')}`;
