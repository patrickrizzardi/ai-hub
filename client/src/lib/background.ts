/**
 * Starts work nothing can wait on, such as a refetch from a click or a socket frame. TanStack's
 * refetches and invalidations resolve even when the request fails (the failure shows on the query
 * itself), so a rejection here is a programming error, and it is reported rather than dropped.
 */
export const inBackground = (work: Promise<unknown>): void => {
  work.catch((error: unknown) => console.error('Background work failed', error));
};
