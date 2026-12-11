import type { SessionKey, SessionStore, SessionStoreEntry } from '@anthropic-ai/claude-agent-sdk';
import SessionMessage from '../../database/models/SessionMessage';
import { carriesWords } from './storedWords';

/*
 * The SDK's transcript mirror, backed by the sessionMessages table. The subprocess still writes
 * its own local JSONL; append() receives a copy of every entry as it is written (execute.ts asks
 * for sessionStoreFlush 'eager', so each entry is its own call, one after another in order, and a
 * turn's steps can be read while it runs), and load() hands the whole transcript back on resume.
 *
 * key.projectKey is ignored: session ids are uuids minted by the hub, so the id alone names a
 * transcript wherever the session runs. The SDK omits key.subpath for the main transcript, which
 * is stored as '' (see the subpath column).
 *
 * listSubkeys is not implemented, so a resume materializes the main transcript only; subagent
 * transcripts are still stored by append().
 *
 * Which session sent a message (fromSessionId, migration 42) is not in the SDK's entry, so the hub
 * notes it here when it hands the message to a turn (noteSender, sessions/turns.ts), under the uuid
 * it stamped the message with, and append() writes it on the row the CLI stores for that message:
 * a `user` entry carries the uuid as its own, and a message folded in mid-turn is an `attachment`
 * of type queued_command whose `source_uuid` is that uuid (both checked against a live CLI run). A
 * note is taken once its row is written. A message that never gets a row of its own (carried into
 * a later turn, or dropped with a cancelled one) has its note taken by whoever handles it
 * (takeSender); a turn whose process failed has its notes forgotten (forgetSender). The owner's
 * messages and the hub's own carry no note and are stored with none.
 */

const subpathOf = (key: SessionKey): string => key.subpath ?? '';

// The sending session of each message handed to a turn and not stored yet, by message uuid.
const senders = new Map<string, string>();

export const noteSender = (messageId: string, fromSessionId: string): void => {
  senders.set(messageId, fromSessionId);
};

// The sender noted for the message, which is forgotten; null when there is none.
export const takeSender = (messageId: string): string | null => {
  const sender = senders.get(messageId) ?? null;
  senders.delete(messageId);
  return sender;
};

export const forgetSender = (messageId: string): void => {
  senders.delete(messageId);
};

// The uuid the hub stamped on the message an entry stores, if it stores one.
const messageIdOf = (entry: SessionStoreEntry): string | null => {
  if (entry.type === 'user') return typeof entry.uuid === 'string' ? entry.uuid : null;
  if (entry.type !== 'attachment') return null;
  const { attachment } = entry as { attachment?: unknown };
  return typeof attachment === 'object' &&
    attachment !== null &&
    'source_uuid' in attachment &&
    typeof attachment.source_uuid === 'string'
    ? attachment.source_uuid
    : null;
};

type WordsListener = (sessionId: string) => void;

const wordsListeners = new Set<WordsListener>();

// Called with the session id after a batch of its main transcript that holds something said is
// stored (observers/trigger.ts); a listener must not throw.
export const onWordsStored = (listener: WordsListener): void => {
  wordsListeners.add(listener);
};

export const sessionStore: SessionStore = {
  // One INSERT per batch, rows in batch order so the id order matches the transcript order.
  // ON CONFLICT DO NOTHING (Sequelize's ignoreDuplicates) makes the (sessionId, subpath, uuid)
  // unique index drop a retried or replayed entry; an entry with no uuid stores NULL there and is
  // never deduplicated, as the SDK asks. A sender's note is taken only once its row is written, so a
  // write that fails and is retried still has it.
  append: async (key, entries) => {
    if (entries.length === 0) return;
    const subpath = subpathOf(key);
    const messageIds = entries.map(messageIdOf);
    await SessionMessage.bulkCreate(
      entries.map((entry, i) => {
        const messageId = messageIds[i] ?? null;
        return {
          sessionId: key.sessionId,
          subpath,
          uuid: entry.uuid ?? null,
          type: entry.type,
          payload: entry,
          fromSessionId: messageId === null ? null : (senders.get(messageId) ?? null),
        };
      }),
      { ignoreDuplicates: true },
    );
    for (const messageId of messageIds) if (messageId !== null) forgetSender(messageId);
    if (subpath === '' && entries.some(carriesWords)) {
      for (const listener of wordsListeners) listener(key.sessionId);
    }
  },

  // null means "never written", which the SDK distinguishes from an empty transcript.
  load: async (key) => {
    const rows = await SessionMessage.findAll({
      where: { sessionId: key.sessionId, subpath: subpathOf(key) },
      order: [['id', 'ASC']],
      attributes: ['payload'],
    });
    if (rows.length === 0) return null;
    // payload is the entry exactly as append() received it, so it carries its own string `type`.
    return rows.map((row) => row.payload as SessionStoreEntry);
  },
};
