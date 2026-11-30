import { createRedactor, NO_REDACTION } from './redact';
import type { RedactionEntry, Redactor } from './redact';
import { redactionEntries } from './redactionEntries';

/*
 * Each user's redactor (redact.ts), built from every secret value the secrets store holds for them
 * (store.ts redactionEntries; a plain project variable is not one). A turn
 * loads it afresh as it starts (claude/execute.ts), as does a transcript read; what has to scrub at
 * once, with no database read (sessions/noting.ts), takes the set last loaded. A turn's own
 * redactor also holds the values its launch was given that the store does not hold as written (a
 * service's connection URL, services/runtimeEnv.ts), put in front so their names are the ones shown
 * (withLaunchValues); the set last loaded stays the user's alone.
 */

// The set each user's values were last loaded as. Kept in process memory, as a running turn's
// environment holds them anyway.
const latest = new Map<number, Redactor>();

// The user's values as they stand now, and the redactor built from them.
export const loadRedaction = async (
  userId: number,
): Promise<{ redactor: Redactor; entries: Array<RedactionEntry> }> => {
  const entries = await redactionEntries(userId);
  const redactor = createRedactor(entries);
  latest.set(userId, redactor);
  return { redactor, entries };
};

// The user's values as they stand now; every turn loads them afresh as it starts.
export const loadRedactor = async (userId: number): Promise<Redactor> =>
  (await loadRedaction(userId)).redactor;

// A launch's own values in front of the user's: where both hold a value, the launch's name for it
// is the one shown (a service password as DB_PASSWORD, not as its sealed secret's name).
export const withLaunchValues = (
  user: ReadonlyArray<RedactionEntry>,
  launch: ReadonlyArray<RedactionEntry>,
): Redactor => createRedactor([...launch, ...user]);

// The set last loaded for the user (by a turn's start or a read), or none before any load.
export const currentRedactor = (userId: number): Redactor => latest.get(userId) ?? NO_REDACTION;
