import { createRedactor, NO_REDACTION } from './redact';
import type { Redactor } from './redact';
import { redactionEntries } from './store';

/*
 * Each user's redactor (redact.ts), built from every secret value the secrets store holds for them
 * (store.ts redactionEntries; a plain project variable is not one). A turn
 * loads it afresh as it starts (claude/execute.ts), as does a transcript read; what has to scrub at
 * once, with no database read (sessions/noting.ts), takes the set last loaded.
 */

// The set each user's values were last loaded as. Kept in process memory, as a running turn's
// environment holds them anyway.
const latest = new Map<number, Redactor>();

// The user's values as they stand now; every turn loads them afresh as it starts.
export const loadRedactor = async (userId: number): Promise<Redactor> => {
  const redactor = createRedactor(await redactionEntries(userId));
  latest.set(userId, redactor);
  return redactor;
};

// The set last loaded for the user (by a turn's start or a read), or none before any load.
export const currentRedactor = (userId: number): Redactor => latest.get(userId) ?? NO_REDACTION;
