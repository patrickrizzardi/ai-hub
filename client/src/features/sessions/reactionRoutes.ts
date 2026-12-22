import type { ReactionAddBody, ReactionView } from '@shared/validation/Reaction';

export interface ReactionHub {
  readonly held: Array<ReactionView>;
  refusal: { readonly status: number; readonly code: string; readonly message: string } | null;
}

export const reactionHub = (held: Array<ReactionView> = []): ReactionHub => ({
  held,
  refusal: null,
});

const json = (answer: unknown, status = 200): Response =>
  new Response(JSON.stringify(answer), { status });

const replace = (hub: ReactionHub, id: string, change: Partial<ReactionView>): Response => {
  const at = hub.held.findIndex((reaction) => reaction.id === id);
  const reaction = hub.held[at];
  if (reaction === undefined) {
    return json({ error: 'No such reaction' }, 404);
  }
  const changed = { ...reaction, ...change };
  hub.held[at] = changed;
  return json(changed);
};

const reactionAction = (hub: ReactionHub, path: string, method: string): Response | undefined => {
  const removal = /^\/reactions\/([^/]+)$/.exec(path);
  if (method === 'DELETE' && removal?.[1] !== undefined) {
    return replace(hub, removal[1], { removedAt: '2026-12-21T10:02:00.000Z' });
  }
  const retry = /^\/reactions\/([^/]+)\/retry$/.exec(path);
  if (method === 'POST' && retry?.[1] !== undefined) {
    return replace(hub, retry[1], { state: 'queued', failure: null });
  }
  return undefined;
};

const addedReaction = (hub: ReactionHub, sessionId: string, body: unknown): Response => {
  if (hub.refusal !== null) {
    return json({ error: hub.refusal.message, code: hub.refusal.code }, hub.refusal.status);
  }
  const given = JSON.parse(typeof body === 'string' ? body : '{}') as ReactionAddBody;
  const added: ReactionView = {
    id: `00000000-0000-4000-8000-${String(hub.held.length + 1).padStart(12, '0')}`,
    sessionId,
    targetKind: given.targetKind,
    targetId: given.targetId,
    emoji: given.emoji,
    quote: '',
    state: 'queued',
    failure: null,
    messageId: null,
    removalMessageId: null,
    createdAt: '2026-12-21T10:00:00.000Z',
    deliveredAt: null,
    removedAt: null,
  };
  hub.held.push(added);
  return json(added, 201);
};

const reactionAnswer = (
  hub: ReactionHub,
  path: string,
  method: string,
  body: unknown,
): Response | undefined => {
  const sessionId = /^\/sessions\/([^/]+)\/reactions$/.exec(path)?.[1];
  if (sessionId === undefined) {
    return reactionAction(hub, path, method);
  }
  if (method === 'GET') {
    return json({ reactions: hub.held.filter((reaction) => reaction.sessionId === sessionId) });
  }
  return method === 'POST' ? addedReaction(hub, sessionId, body) : undefined;
};

interface ReactionRequest {
  readonly method: string;
  readonly path: string;
  readonly body: unknown;
}

export const reactionRoute = (
  hub: ReactionHub,
  { method, path, body }: ReactionRequest,
  seen: Array<{ method: string; path: string }>,
): Response | undefined => {
  const answer = reactionAnswer(hub, path, method, body);
  if (answer !== undefined) {
    seen.push({ method, path });
  }
  return answer;
};
