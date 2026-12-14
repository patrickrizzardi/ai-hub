import { randomUUID } from 'node:crypto';
import { NO_ATTACHMENTS } from '../images/pass';
import { observedReach } from '../org/reach';
import { hubSettings } from '../settings/hubSettings';
import { dispatch, deliverHubMessage, hubAttachOf } from '../sessions/dispatch';
import { clearHoldsOfRetired } from '../sessions/pause';
import { publishObserversChanged, publishSessionUpdated } from '../sessions/sessions';
import {
  observerFeedMessage,
  observerRecapMessage,
  observerRulingsMessage,
} from '../sessions/hubMessage';
import type { ObserverFeedSession } from '../sessions/hubMessage';
import { feedOf, firstCursorOf } from './feed';
import type { FeedLine } from './feed';
import { agentNameOf, labelsOf } from './names';
import { rulingsOf } from './rulings';
import {
  cursorsOf,
  observerRowOf,
  recentSuggestionsOf,
  saveCursors,
  saveObserverSession,
} from './store';
import type { ObserverKey, ObserverRow } from './store';
import { treeSessionsOf } from './tree';
import Session from '../../database/models/Session';

const WATCHED_MODES: ReadonlyArray<string> = ['work', 'brief'];

interface Read {
  sessions: Array<ObserverFeedSession>;
  cursors: Map<string, number>;
  fedFrom: Map<string, number>;
}

const readFeeds = async (key: ObserverKey, row: ObserverRow | null): Promise<Read> => {
  const { targets } = await observedReach(key.userId, key.observerAgentId);
  const names = new Map(targets.map(({ agentId, name }) => [agentId, name]));
  const members = (await treeSessionsOf(key.userId, key.rootSessionId)).flatMap((member) =>
    member.agentId !== null && names.has(member.agentId) && WATCHED_MODES.includes(member.mode)
      ? [{ id: member.id, agentName: names.get(member.agentId) ?? '' }]
      : [],
  );
  const stored = row === null ? new Map<string, number>() : await cursorsOf(row.id);
  const feeds = await Promise.all(
    members.map(async ({ id, agentName }) => {
      const cursor = stored.get(id) ?? (await firstCursorOf(id));
      return { id, agentName, cursor, feed: await feedOf(id, cursor, agentName) };
    }),
  );
  const senderIds = [
    ...new Set(feeds.flatMap(({ feed }) => feed.lines.flatMap((line) => line.fromSessionId ?? []))),
  ];
  const senders = await labelsOf(key.userId, senderIds);
  const spoken = (line: FeedLine): ObserverFeedSession['lines'][number] | null => {
    if (line.fromSessionId === null) return line;
    const sender = senders.get(line.fromSessionId);
    if (sender?.mode === 'observe') return null;
    return {
      ...line,
      speaker: `${sender?.agentName ?? 'an agent'} (session ${line.fromSessionId})`,
    };
  };
  return {
    sessions: feeds.flatMap(({ id, agentName, feed }) => {
      const lines = feed.lines.flatMap((line) => spoken(line) ?? []);
      return lines.length === 0 ? [] : [{ sessionId: id, agentName, lines }];
    }),
    cursors: new Map(feeds.map(({ id, feed }) => [id, feed.lastMessageId])),
    fedFrom: new Map(feeds.map(({ id, cursor }) => [id, cursor])),
  };
};

const mustRollOver = async (row: ObserverRow): Promise<boolean> => {
  const session = await Session.findByPk(row.sessionId, { attributes: ['contextTokens'] });
  const { contextNudgeTokens } = await hubSettings();
  return (
    session?.contextTokens !== null &&
    session?.contextTokens !== undefined &&
    contextNudgeTokens > 0 &&
    session.contextTokens >= contextNudgeTokens
  );
};

const startObserverSession = async (key: ObserverKey, text: string): Promise<string> => {
  const sessionId = randomUUID();
  const observerName = await agentNameOf(key.userId, key.observerAgentId);
  const [root] = (await labelsOf(key.userId, [key.rootSessionId])).values();
  await dispatch({
    userId: key.userId,
    agentId: key.observerAgentId,
    projectId: null,
    newSessionId: sessionId,
    mode: 'observe',
    title: `${observerName} observing ${root?.title ?? key.rootSessionId}`,
    skipRelevance: true,
    attach: hubAttachOf,
    text,
  });
  return sessionId;
};

export const look = async (key: ObserverKey): Promise<void> => {
  const row = await observerRowOf(key);
  const { sessions, cursors, fedFrom } = await readFeeds(key, row);
  if (sessions.length === 0) {
    if (row !== null) await saveCursors(row.id, cursors);
    return;
  }
  const feedText = observerFeedMessage(sessions);
  if (row !== null && !(await mustRollOver(row))) {
    await deliverHubMessage(key.userId, row.sessionId, {
      text: feedText,
      fromSessionId: null,
      attachments: NO_ATTACHMENTS,
    });
    await saveCursors(row.id, cursors);
    return;
  }
  const recap = row === null ? [] : [observerRecapMessage(await recentSuggestionsOf(row.id))];
  const { lines: rulings, omitted } = await rulingsOf(fedFrom);
  const earlier = rulings.length === 0 ? [] : [observerRulingsMessage(rulings, omitted)];
  const sessionId = await startObserverSession(key, [...recap, ...earlier, feedText].join('\n\n'));
  const { id: observerId, replacedSessionId } = await saveObserverSession(key, sessionId);
  publishSessionUpdated(key.userId, sessionId);
  if (replacedSessionId !== null) {
    await clearHoldsOfRetired(key.userId, replacedSessionId);
    publishSessionUpdated(key.userId, replacedSessionId);
  }
  await saveCursors(observerId, cursors);
  publishObserversChanged(key.userId, key.rootSessionId);
};
