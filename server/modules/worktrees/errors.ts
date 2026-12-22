import { GitError } from '../git/errors';
import { GithubError } from '../github/client';
import { fenceQuoteAt } from '../quotedText';
import type { QuotedText } from '../quotedText';

/*
 * A refusal of the worktrees module whose message is written for the agent that asked (or the owner
 * reading an approval's error): what was refused and what to do instead. The hub tools pass it on
 * as written (sessions/hubGit.ts), as they do a GitError (git/errors.ts) and a GithubError
 * (github/client.ts), whose messages are written the same way; anything else is a bug and reaches
 * the agent as the hub's fixed text.
 */
export class WorktreeError extends Error {
  override readonly name = 'WorktreeError';
  readonly quote: QuotedText | null;

  constructor(message: string, quote: QuotedText | null = null) {
    super(message);
    this.quote = quote;
  }
}

// The text of a refusal written to be shown, or null for an error that is not one.
export const shownText = (error: unknown): string | null =>
  error instanceof WorktreeError || error instanceof GitError || error instanceof GithubError
    ? error.message
    : null;

/*
 * The same, with the outside words it quotes (each class's `quote`: GitHub's or git's own text,
 * which anyone who can push a commit or answer as GitHub can shape) passed through `fence`, the
 * agent's answer's boundary (sessions/hubGitContext.ts).
 */
export const fencedText = (error: unknown, fence: (text: string) => string): string | null => {
  const text = shownText(error);
  if (text === null) return null;
  const { quote } = error as { quote: QuotedText | null };
  return fenceQuoteAt(text, quote, fence);
};
