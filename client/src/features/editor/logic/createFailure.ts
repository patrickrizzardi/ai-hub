import { describeFailure } from '@/lib/failure';

import type { ApiError } from '../../library/api/http';

/**
 * Why a worktree of the owner's was not made. A base the hub's schema refuses answers 400 with only
 * "Invalid input" as its message and the reason, naming the base, in its issues, so those are read
 * first; any other refusal's message is already the words to show.
 */
export const createFailureText = (error: ApiError): string => {
  const reasons = error.issues.map((issue) => issue.message).join(' ');
  return reasons === '' ? describeFailure(error).message : reasons;
};
