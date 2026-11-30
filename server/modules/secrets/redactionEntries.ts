import Secret from '../../database/models/Secret';
import { activeKeyring, open, SecretOpenError } from './crypto';
import { SecretsError, unreadableSecretMessage } from './errors';
import type { UnreadableSecret } from './errors';
import type { RedactionEntry } from './redact';

/*
 * Every secret value the user holds, each with the name it is shown as when scrubbed: a project
 * secret's variable name, else its own name (the GitHub token, an account's name for its token).
 * A plain project variable is configuration, not a secret, and is left out, so its value passes
 * through agent output as written. For the redaction pass alone (userRedactor.ts), which is not a
 * use: nothing is stamped or pushed.
 *
 * Fails closed: a value that will not open (sealed with a key this hub does not hold, or damaged)
 * cannot be scrubbed, so output could carry it with its secrets showing. The load then throws a SecretsError
 * naming each such secret (name and id, never a value), and every caller of the redactor load
 * (transcripts, logs, the host command log, tool outputs, titles, a turn's start) refuses with it
 * rather than pass text through. Thrown, not returned, because the redactor load already fails
 * that way (a missing key throws from activeKeyring) and all its callers already refuse on a
 * throw; a returned error would add a check to each of them that one forgotten check turns back
 * into a leak. O(n) time and memory in the user's secrets.
 */
export const redactionEntries = async (userId: number): Promise<Array<RedactionEntry>> => {
  const rows = await Secret.findAll({ where: { userId, plain: false } });
  // a user with nothing stored needs no key
  if (rows.length === 0) return [];
  const keyring = activeKeyring();
  const entries: Array<RedactionEntry> = [];
  const unreadable: Array<UnreadableSecret> = [];
  for (const row of rows) {
    try {
      entries.push({
        label: row.envName ?? row.name,
        value: open(keyring, row, { userId, kind: row.kind, id: row.id }),
      });
    } catch (error) {
      if (!(error instanceof SecretOpenError)) throw error;
      console.error(`Secret ${row.id} would not open for redaction`, error);
      unreadable.push(row);
    }
  }
  if (unreadable.length > 0) {
    throw new SecretsError(unreadable.map(unreadableSecretMessage).join(' '), 'conflict');
  }
  return entries;
};
