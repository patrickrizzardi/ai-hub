/*
 * Takes secrets out of text before it is stored in the run's status or written to a log: a run's
 * error is shown on the Backups page and read by the admin, and an error from a tool or the bucket
 * can echo what it was given. Every secret of at least MIN_SECRET_LENGTH characters is replaced
 * wherever it occurs; a shorter one is not a secret worth the false matches. O(text * secrets).
 */
const MIN_SECRET_LENGTH = 4;

export const redactSecrets = (text: string, secrets: ReadonlyArray<string>): string => {
  let redacted = text;
  for (const secret of secrets) {
    if (secret.length >= MIN_SECRET_LENGTH) redacted = redacted.replaceAll(secret, '[redacted]');
  }
  return redacted;
};
