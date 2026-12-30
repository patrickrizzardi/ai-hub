const isMissing = (error: unknown): boolean =>
  error instanceof Error && 'code' in error && error.code === 'ENOENT';

export const orWhenMissing = async <Value, Fallback>(
  read: Promise<Value>,
  whenMissing: Fallback,
): Promise<Value | Fallback> =>
  read.catch((error: unknown) => {
    if (isMissing(error)) return whenMissing;
    throw error;
  });

export const orWhenMissingSync = <Value, Fallback>(
  read: () => Value,
  whenMissing: Fallback,
): Value | Fallback => {
  try {
    return read();
  } catch (error) {
    if (isMissing(error)) return whenMissing;
    throw error;
  }
};
