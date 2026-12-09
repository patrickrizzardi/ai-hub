/*
 * A refusal of the door verdict whose message is safe to show the owner. `kind` is what the
 * transport maps to a status (transport/errors.ts): 'notFound' (404) a project that is not the
 * owner's, one with no GitHub repository, or a pull request GitHub does not have; 'conflict' (409)
 * the pull request's head moved while the verdict was read, so nothing was stored; 'unavailable'
 * (502) GitHub or the owner's token could not be read.
 */
export type DoorVerdictErrorKind = 'notFound' | 'conflict' | 'unavailable';

export class DoorVerdictError extends Error {
  readonly kind: DoorVerdictErrorKind;

  constructor(message: string, kind: DoorVerdictErrorKind) {
    super(message);
    this.kind = kind;
  }
}
