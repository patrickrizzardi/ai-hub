/*
 * A refusal of the toolchains module whose message is safe to show a user. `kind` follows the
 * services module's (services/errors.ts): 'notFound' is a toolchain or an install that does not
 * exist; 'invalid' is input no toolchain could take (a version not in its definition's form);
 * 'conflict' is anything the current state of the vendor or the cache refuses.
 *
 * `code` is the stable name a caller keys on:
 *  - unverifiable: the download could not be shown to be the vendor's (no checksum published for
 *    it, a checksum that does not match, a length other than the vendor lists)
 *  - hostRefused: an address, or a redirect, on a host the definition does not list, or not HTTPS
 *  - vendorFailed: the vendor did not answer, answered with an error, or answered something the
 *    definition cannot read
 *  - archiveRefused: tar refused the archive, or the unpacked tree holds something an install may
 *    not (toolchains/tree.ts)
 *  - notHubInstall: the install's folder exists but holds no record the hub wrote
 */

export type ToolchainsErrorKind = 'notFound' | 'invalid' | 'conflict';

export type ToolchainsErrorCode =
  | 'unknownToolchain'
  | 'versionInvalid'
  | 'unverifiable'
  | 'hostRefused'
  | 'vendorFailed'
  | 'archiveRefused'
  | 'notHubInstall';

export class ToolchainsError extends Error {
  readonly kind: ToolchainsErrorKind;

  readonly code: ToolchainsErrorCode;

  constructor(message: string, kind: ToolchainsErrorKind, code: ToolchainsErrorCode) {
    super(message);
    this.kind = kind;
    this.code = code;
  }
}
