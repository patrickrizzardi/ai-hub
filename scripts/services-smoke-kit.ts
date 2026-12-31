export const refusalOf = async (work: Promise<unknown>): Promise<string> =>
  work.then(
    () => 'accepted',
    (error: unknown) => (error as { code?: string }).code ?? String(error),
  );

export const expectCode = (what: string, got: string, want: string): void => {
  if (got !== want) throw new Error(`${what}: expected ${want}, got ${got}`);
};

export const seconds = (since: number): string => `${((Date.now() - since) / 1000).toFixed(1)} s`;
