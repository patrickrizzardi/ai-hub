import type { WalkthroughErrorCode } from '../../../../shared/validation/Walkthrough';

export type WalkthroughErrorKind = 'invalid' | 'notFound' | 'conflict';

export class WalkthroughError extends Error {
  readonly kind: WalkthroughErrorKind;
  readonly code: WalkthroughErrorCode | undefined;

  constructor(message: string, kind: WalkthroughErrorKind, code?: WalkthroughErrorCode) {
    super(message);
    this.kind = kind;
    this.code = code;
  }
}
