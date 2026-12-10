import { githubApi } from '../github/client';

/*
 * The only GitHub writes the proof comment makes, and the only place in the hub's door-verdict
 * code that holds a write method (proofComment/noMerge.test.ts holds it to that): create one
 * comment on a pull request, and edit one comment by its id. The paths are built here from a
 * repository slug and numbers, never from a caller's string, and nothing deletes a comment.
 */

interface CommentAnswer {
  id?: number;
  body?: string;
  user?: { login?: string };
}

export interface ListedComment {
  id: number;
  body: string;
  authorLogin: string;
}

const idOf = (answer: CommentAnswer): number => {
  if (answer.id === undefined || !Number.isSafeInteger(answer.id)) {
    throw new Error('GitHub did not give the comment an id');
  }
  return answer.id;
};

export const ownLogin = async (token: string): Promise<string> => {
  const me = await githubApi.request<{ login?: string }>(token, 'GET', '/user');
  if (me.login === undefined || me.login === '') throw new Error('GitHub did not name the token');
  return me.login;
};

export const listComments = async (
  token: string,
  slug: string,
  prNumber: number,
): Promise<Array<ListedComment>> => {
  const page = await githubApi.list<CommentAnswer>(
    token,
    `/repos/${slug}/issues/${prNumber}/comments?per_page=100`,
  );
  return page.items.map((item) => ({
    id: idOf(item),
    body: item.body ?? '',
    authorLogin: item.user?.login ?? '',
  }));
};

export const createComment = async (
  token: string,
  slug: string,
  prNumber: number,
  body: string,
): Promise<number> =>
  idOf(
    await githubApi.request<CommentAnswer>(
      token,
      'POST',
      `/repos/${slug}/issues/${prNumber}/comments`,
      { body },
    ),
  );

export const editComment = async (
  token: string,
  slug: string,
  commentId: number,
  body: string,
): Promise<void> => {
  if (!Number.isSafeInteger(commentId) || commentId < 1) {
    throw new Error(`${commentId} is not a comment id`);
  }
  await githubApi.request<CommentAnswer>(
    token,
    'PATCH',
    `/repos/${slug}/issues/comments/${commentId}`,
    { body },
  );
};
