import { GitError } from '../git/errors';
import { GithubError } from '../github/client';

/*
 * A refusal of the worktrees module whose message is written for the agent that asked (or the owner
 * reading an approval's error): what was refused and what to do instead. The hub tools pass it on
 * as written (sessions/hubGit.ts), as they do a GitError (git/errors.ts) and a GithubError
 * (github/client.ts), whose messages are written the same way; anything else is a bug and reaches
 * the agent as the hub's fixed text.
 */
export class WorktreeError extends Error {
  override readonly name = 'WorktreeError';
  // outside words quoted in the message (GitHub's reason for refusing a push); '' when none
  readonly quoted: string;

  constructor(message: string, quoted = '') {
    super(message);
    this.quoted = quoted;
  }
}

// The text of a refusal written to be shown, or null for an error that is not one.
export const shownText = (error: unknown): string | null =>
  error instanceof WorktreeError || error instanceof GitError || error instanceof GithubError
    ? error.message
    : null;

/*
 * The same, with the outside words it quotes (each class's `quoted`: GitHub's or git's own text,
 * which anyone who can push a commit or answer as GitHub can shape) passed through `fence`, the
 * agent's answer's boundary (sessions/hubGitContext.ts).
 */
export const fencedText = (error: unknown, fence: (text: string) => string): string | null => {
  const text = shownText(error);
  if (text === null) return null;
  const { quoted } = error as { quoted: string };
  return quoted === '' ? text : text.replace(quoted, fence(quoted));
};
