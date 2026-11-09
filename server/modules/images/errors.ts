/*
 * A refusal of the images module whose message is safe to show the owner or the agent. `kind` maps
 * to an HTTP status (transport/errors.ts): 'invalid' is an image or upload the hub will not take (a
 * type it does not accept, a size over the limit, bytes that are not the image they claim to be, a
 * chunk past the end); 'notFound' an upload, image or session that is not the caller's or does not
 * exist; 'conflict' an image already sent.
 */

export type ImageErrorKind = 'invalid' | 'notFound' | 'conflict';

export class ImageError extends Error {
  readonly kind: ImageErrorKind;

  constructor(message: string, kind: ImageErrorKind) {
    super(message);
    this.kind = kind;
  }
}
