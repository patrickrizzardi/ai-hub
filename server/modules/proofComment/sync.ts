import { GithubError } from '../github/client';
import { storedVerdicts } from '../doorVerdict/store';
import { createComment, editComment, listComments, ownLogin } from './githubComments';
import { proofPageUrl } from './publicOrigin';
import { bodyHash, proofMarker, renderProofComment } from './render';
import { saveFailure, saveWritten, storedProofComment } from './store';
import type { ProofCommentRow } from './store';

/*
 * Keeps one comment on a GitHub pull request current with the pull request's door verdict at its
 * head: the proof page link, the verdict and the head SHA. Called by the verdict sweep once the
 * head's verdict is stored; an agent is never involved. It posts the comment the first time and
 * edits that same comment (by the id kept in prProofComments) after, so a pull request never has
 * two; a pass whose text is what the comment already says makes no GitHub request.
 *
 * When the row is lost (or the comment was deleted by hand) the pull request's comments are read for
 * the hidden marker before anything is posted, and only the comment the token's own user wrote with
 * the marker is taken over. A refusal is returned as a value and kept in the row, never thrown.
 */

export interface ProofCommentTarget {
  userId: number;
  projectId: number;
  slug: string;
  token: string;
  origin: string;
  prNumber: number;
  headSha: string;
}

export type ProofCommentResult =
  | { kind: 'unchanged' | 'posted' | 'edited' | 'noVerdict' }
  | { kind: 'failed'; error: GithubError };

const takeOverOwn = async (target: ProofCommentTarget): Promise<number | null> => {
  const marker = proofMarker(target.projectId, target.prNumber);
  const [login, comments] = await Promise.all([
    ownLogin(target.token),
    listComments(target.token, target.slug, target.prNumber),
  ]);
  const own = comments.find(
    (comment) =>
      comment.body.startsWith(marker) && comment.authorLogin.toLowerCase() === login.toLowerCase(),
  );
  return own?.id ?? null;
};

const write = async (
  target: ProofCommentTarget,
  row: ProofCommentRow | null,
  body: string,
): Promise<{ commentId: number; kind: 'posted' | 'edited' }> => {
  const knownCommentId = row?.commentId ?? null;
  if (knownCommentId !== null) {
    try {
      await editComment(target.token, target.slug, knownCommentId, body);
      return { commentId: knownCommentId, kind: 'edited' };
    } catch (error) {
      if (!(error instanceof GithubError && error.kind === 'notFound')) throw error;
    }
  }
  const own = await takeOverOwn(target);
  if (own !== null) {
    await editComment(target.token, target.slug, own, body);
    return { commentId: own, kind: 'edited' };
  }
  return {
    commentId: await createComment(target.token, target.slug, target.prNumber, body),
    kind: 'posted',
  };
};

export const syncProofComment = async (target: ProofCommentTarget): Promise<ProofCommentResult> => {
  const view = (await storedVerdicts(target.userId, target.projectId, target.prNumber)).find(
    (stored) => stored.headSha === target.headSha,
  );
  if (view === undefined) return { kind: 'noVerdict' };
  const body = renderProofComment(
    view,
    proofPageUrl(target.origin, target.projectId, target.prNumber),
  );
  const hash = bodyHash(body);
  const row = await storedProofComment(target.projectId, target.prNumber);
  if (row?.bodyHash === hash) return { kind: 'unchanged' };
  try {
    const written = await write(target, row, body);
    await saveWritten(target.userId, target.projectId, target.prNumber, {
      commentId: written.commentId,
      bodyHash: hash,
    });
    return { kind: written.kind };
  } catch (error) {
    if (!(error instanceof GithubError)) throw error;
    await saveFailure(target.userId, target.projectId, target.prNumber, error.message);
    return { kind: 'failed', error };
  }
};
