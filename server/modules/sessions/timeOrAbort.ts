// Resolves after ms, or when one of the signals fires, whichever is first.
export const timeOrAbort = async (
  ms: number,
  ...signals: Array<AbortSignal | undefined>
): Promise<void> => {
  const signal = AbortSignal.any(signals.filter((one) => one !== undefined));
  if (signal.aborted) return;
  const ended = new AbortController();
  const timer = setTimeout(() => {
    ended.abort();
  }, ms);
  const either = AbortSignal.any([signal, ended.signal]);
  await new Promise<undefined>((resolve) => {
    either.addEventListener('abort', () => {
      resolve(undefined);
    });
  });
  clearTimeout(timer);
};
