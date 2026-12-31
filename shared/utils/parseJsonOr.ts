export const parseJsonOr = (text: string | Buffer, fallback: null | undefined): unknown => {
  try {
    return JSON.parse(text.toString('utf8')) as unknown;
  } catch {
    return fallback;
  }
};
