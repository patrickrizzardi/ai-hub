/*
 * A failure running git whose message is safe to show a caller's user. `kind` is what a caller maps
 * to its own vocabulary (an HTTP status): 'noToken' is a user with no GitHub token in the secrets
 * store. For the hub repositories' git (repoGit.ts, hubRepo.ts): 'repoRefused' is a hub-owned
 * repository whose configuration or layout holds
 * something the hub never wrote, so no git runs in it; 'worktreeFailed' a local operation that
 * failed; 'remoteFailed' a fetch or push GitHub refused or that could not reach it. The message is
 * fixed text, or names only paths, refs and setting names, or, for a local failure nothing else
 * explains, git's own first error line (`quoted`): a remote operation's output can echo the address
 * and credentials it was given, so it is logged scrubbed (git.ts) and never reaches the caller.
 *
 * Any other failure of git (a spawn that throws, a repository that cannot be made) is a plain Error: it is a bug
 * or a full disk, and the detail belongs in the log.
 */
export type GitErrorKind = 'noToken' | 'repoRefused' | 'worktreeFailed' | 'remoteFailed';

export class GitError extends Error {
  readonly kind: GitErrorKind;
  // git's own words quoted in the message (a local failure's first error line, which can name a
  // file a commit brought in); '' when none
  readonly quoted: string;

  constructor(message: string, kind: GitErrorKind, quoted = '') {
    super(message);
    this.kind = kind;
    this.quoted = quoted;
  }
}
