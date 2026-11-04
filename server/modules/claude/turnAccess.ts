import type { SessionStore } from '@anthropic-ai/claude-agent-sdk';
import { LibraryError } from '../library/errors';
import { SecretsError } from '../secrets/errors';
import type { Redactor } from '../secrets/redact';
import { projectEnvironment } from '../secrets/store';
import { accountForTurn } from '../sessions/account';
import { TurnError } from './runError';

/*
 * What a turn's agent is given besides its run options, worked out as each turn starts
 * (execute.ts): its account and token, its environment, and the transcript store it writes
 * through. A refusal on the way (no account, no token, a secret that will not open) becomes a
 * TurnError, which the turn shows as written.
 */

// The token goes to the sandbox on a descriptor (confine.ts); env is the agent's whole environment:
// its project's secrets under the hub's own PATH and HOME, which no secret can replace; redactor
// scrubs the agent process's logs.
export interface TurnAccess {
  token: string;
  env: Record<string, string | undefined>;
  redactor: Redactor;
}

// The transcript store a turn's CLI is given: every entry is scrubbed of the user's secret values
// on its way into sessionMessages and on its way back out to a resume (secrets/redact.ts).
export const redactingStore = (store: SessionStore, redactor: Redactor): SessionStore => ({
  ...store,
  append: async (key, entries) =>
    store.append(
      key,
      entries.map((entry) => redactor.value(entry)),
    ),
  load: async (key) => (await store.load(key))?.map((entry) => redactor.value(entry)) ?? null,
});

// The turn's account and its token (sessions/account.ts); a refusal there is shown as written.
export const turnAccount = async (session: {
  userId: number;
  id: string;
}): Promise<{ accountId: number; token: string }> => {
  try {
    return await accountForTurn(session.userId, session.id);
  } catch (error) {
    if (error instanceof LibraryError) {
      throw new TurnError(error.message, { kind: 'unknown', cause: error });
    }
    throw error;
  }
};

// The project's secrets for the agent's environment (secrets/store.ts); a secret that will not open
// refuses the turn with its own message, which names the secret and says to enter it again.
export const turnEnvironment = async (
  userId: number,
  projectId: number | null,
): Promise<Record<string, string>> => {
  if (projectId === null) return {};
  try {
    return await projectEnvironment(userId, projectId);
  } catch (error) {
    if (error instanceof SecretsError) {
      throw new TurnError(error.message, { kind: 'auth', cause: error });
    }
    throw error;
  }
};
