/*
 * A failure running git whose message is safe to show a caller's user. `kind` is what a caller maps
 * to its own vocabulary (an HTTP status): 'cloneFailed' is a repository that could not be cloned
 * (it does not exist, the token cannot read it, GitHub or the network failed, the clone took too
 * long); 'notConfigured' is a server with no GitHub token set; 'readFailed' is a local read of a
 * workspace that failed (not a repository, a missing commit, a timeout). The message is fixed text: git's
 * own output can echo the address and credentials it was given, so it is logged scrubbed
 * (git.ts) and never reaches the caller.
 *
 * Any other failure of git (an init that fails, a spawn that throws) is a plain Error: it is a bug
 * or a full disk, and the detail belongs in the log.
 */
export type GitErrorKind = 'cloneFailed' | 'notConfigured' | 'readFailed';

export class GitError extends Error {
  readonly kind: GitErrorKind;

  constructor(message: string, kind: GitErrorKind) {
    super(message);
    this.kind = kind;
  }
}
