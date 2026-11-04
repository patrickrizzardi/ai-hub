/*
 * A failure running git whose message is safe to show a caller's user. `kind` is what a caller maps
 * to its own vocabulary (an HTTP status): 'cloneFailed' is a repository that could not be cloned
 * (it does not exist, the token cannot read it, GitHub or the network failed, the clone took too
 * long); 'noToken' is a user with no GitHub token in the secrets store; 'readFailed' is a local read of a
 * workspace that failed (not a repository, a missing commit, a timeout). For a worktree's git
 * (repoGit.ts): 'repoRefused' is a hub-owned repository whose configuration or layout holds
 * something the hub never wrote, so no git runs in it; 'worktreeFailed' a local operation that
 * failed; 'remoteFailed' a fetch or push GitHub refused or that could not reach it. The message is
 * fixed text, or names only paths, refs and setting names, or, for a local failure nothing else
 * explains, git's own first error line (`quoted`): a remote operation's output can echo the address
 * and credentials it was given, so it is logged scrubbed (git.ts) and never reaches the caller.
 *
 * Any other failure of git (an init that fails, a spawn that throws) is a plain Error: it is a bug
 * or a full disk, and the detail belongs in the log.
 */
export type GitErrorKind =
  'cloneFailed' | 'noToken' | 'readFailed' | 'repoRefused' | 'worktreeFailed' | 'remoteFailed';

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
