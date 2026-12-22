import type { LiveSession, LiveState } from './live';
import { notice, withItem } from './liveBuilders';

export const clientIdOfSend = (order: number): string => `send-${order}`;

export const awaitingFor = (
  state: LiveState,
  clientId: string | undefined,
): { id: string; entry: LiveSession['awaiting'][number] } | null => {
  let found: { id: string; entry: LiveSession['awaiting'][number] } | null = null;
  for (const [id, s] of Object.entries(state)) {
    for (const entry of clientId === undefined ? s.awaiting.slice(0, 1) : s.awaiting) {
      const better =
        clientId === undefined
          ? found === null || entry.order < found.entry.order
          : entry.clientId === clientId;
      if (better) {
        found = { id, entry };
      }
    }
  }
  return found;
};

const unforced = (state: LiveState, clientId: string, message: string, at: number): LiveState => {
  const holder = Object.entries(state).find(([, s]) =>
    s.queued.some((item) => item.forceClientId === clientId),
  );
  if (holder === undefined) {
    return state;
  }
  const [id, s] = holder;
  return {
    ...state,
    [id]: notice(
      {
        ...s,
        queued: s.queued.map((item) =>
          item.forceClientId === clientId
            ? { ...item, interrupting: false, forceClientId: undefined }
            : item,
        ),
      },
      { tone: 'warn', text: message, keep: true },
      at,
    ),
  };
};

export const refusedSend = (
  state: LiveState,
  message: string,
  at: number,
  clientId: string | undefined,
): LiveState => {
  const oldest = awaitingFor(state, clientId);
  if (oldest === null) {
    return clientId === undefined ? state : unforced(state, clientId, message, at);
  }
  const holder = state[oldest.id];
  if (holder === undefined) {
    return state;
  }
  const head = oldest.entry;
  const rest = holder.awaiting.filter((entry) => entry !== head);
  const waiting = holder.queued.find((item) => item.key === head.key);
  const settled: LiveSession = {
    ...holder,
    awaiting: rest,
    queued: holder.queued.filter((item) => item !== waiting),
    items: holder.items.map((item) =>
      item.kind === 'user' && item.key === head.key ? { ...item, undelivered: true } : item,
    ),
    ...(head.opened ? { open: false, openedAt: null } : {}),
  };
  const shown =
    waiting === undefined
      ? settled
      : withItem(settled, (key, turn) => ({
          kind: 'user',
          key,
          turn,
          text: waiting.text,
          ...(waiting.images === undefined ? {} : { images: waiting.images }),
          ...(waiting.files === undefined ? {} : { files: waiting.files }),
          at: waiting.at,
          undelivered: true,
        }));
  return {
    ...state,
    [oldest.id]: notice(shown, { tone: 'warn', text: message, keep: true }, at),
  };
};
