import type { SessionKey, SessionStore, SessionStoreEntry } from '@anthropic-ai/claude-agent-sdk';
import SessionMessage from '../../database/models/SessionMessage';

/*
 * The SDK's transcript mirror, backed by the sessionMessages table. The subprocess still writes
 * its own local JSONL; append() receives a copy of every entry, and load() hands the whole
 * transcript back on resume.
 *
 * key.projectKey is ignored: session ids are uuids minted by the hub, so the id alone names a
 * transcript wherever the session runs. The SDK omits key.subpath for the main transcript, which
 * is stored as '' (see the subpath column).
 *
 * listSubkeys is not implemented, so a resume materializes the main transcript only; subagent
 * transcripts are still stored by append().
 */

const subpathOf = (key: SessionKey): string => key.subpath ?? '';

export const sessionStore: SessionStore = {
  // One INSERT per batch, rows in batch order so the id order matches the transcript order.
  // ON CONFLICT DO NOTHING (Sequelize's ignoreDuplicates) makes the (sessionId, subpath, uuid)
  // unique index drop a retried or replayed entry; an entry with no uuid stores NULL there and is
  // never deduplicated, as the SDK asks.
  append: async (key, entries) => {
    if (entries.length === 0) return;
    const subpath = subpathOf(key);
    await SessionMessage.bulkCreate(
      entries.map((entry) => ({
        sessionId: key.sessionId,
        subpath,
        uuid: entry.uuid ?? null,
        type: entry.type,
        payload: entry,
      })),
      { ignoreDuplicates: true },
    );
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
