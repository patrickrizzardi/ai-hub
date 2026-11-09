import type { ToolchainsErrorCode } from '../../../shared/validation/Toolchains';

// cspell:words unsquashfs

/*
 * A refusal of the toolchains module whose message is safe to show a user. `kind` maps to an HTTP
 * status (transport/errors.ts), as the services module's does (services/errors.ts): 'notFound' is
 * a toolchain, a project or an install that does not exist; 'invalid' is input no toolchain could
 * take (a version not in its definition's form, one its vendor says does not exist); 'conflict' is
 * anything the current state of the settings, the vendor or the cache refuses.
 *
 * `code` is the stable name a caller keys on, every one listed with its meaning in
 * shared/validation/Toolchains.ts (toolchainsErrorCodes). The installer's own:
 *  - unverifiable: the download could not be shown to be the vendor's (no checksum published for
 *    it, a length other than the vendor lists or the download declared)
 *  - checksumMismatch: its digest (sha256, or sha512 for npm's) is not the vendor's or the
 *    definition's pin
 *  - hostRefused: an address, or a redirect, on a host the definition does not list, or not HTTPS
 *  - vendorFailed: the vendor did not answer, answered with an error, or answered something the
 *    definition cannot read
 *  - archiveRefused: tar, xz, unsquashfs or the zip reader refused the archive, or the unpacked
 *    tree holds something an install may not (toolchains/tree.ts)
 *  - notHubInstall: the install's folder exists but holds no record the hub wrote
 *  - noDiskSpace: the cache volume is full
 */

export type ToolchainsErrorKind = 'notFound' | 'invalid' | 'conflict';

export type { ToolchainsErrorCode };

export class ToolchainsError extends Error {
  readonly kind: ToolchainsErrorKind;

  readonly code: ToolchainsErrorCode;

  constructor(message: string, kind: ToolchainsErrorKind, code: ToolchainsErrorCode) {
    super(message);
    this.kind = kind;
    this.code = code;
  }
}

// A full volume, said as the owner can act on it.
export const noDiskSpace = (label: string): ToolchainsError =>
  new ToolchainsError(
    `The toolchains volume ran out of space while installing ${label}; remove files of versions no project uses, or give the volume more room`,
    'conflict',
    'noDiskSpace',
  );
