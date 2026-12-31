import type { SessionTreeEntry } from './api/types';

interface BulkRetireBody {
  readonly ids: ReadonlyArray<string>;
  readonly retired: boolean;
}

const bulkRetireAnswer = (
  held: ReadonlyArray<Array<SessionTreeEntry>>,
  refuse: Readonly<Record<string, string>>,
  { ids, retired }: BulkRetireBody,
): {
  changed: Array<Omit<SessionTreeEntry, 'ownCostMicros' | 'subtreeCostMicros'>>;
  refused: Array<{ sessionId: string; reason: string }>;
} => {
  const changed: Array<Omit<SessionTreeEntry, 'ownCostMicros' | 'subtreeCostMicros'>> = [];
  const refused: Array<{ sessionId: string; reason: string }> = [];
  for (const id of ids) {
    const reason = refuse[id];
    const group = held.find((rows) => rows.some((row) => row.id === id));
    const index = group?.findIndex((row) => row.id === id) ?? -1;
    const row = group?.[index];
    if (reason !== undefined) {
      refused.push({ sessionId: id, reason });
    } else if (group !== undefined && row !== undefined && row.retired !== retired) {
      group[index] = { ...row, retired };
      const { ownCostMicros: _own, subtreeCostMicros: _subtree, ...view } = group[index];
      changed.push(view);
    }
  }
  return { changed, refused };
};

export const bulkRetireFake = (
  held: ReadonlyArray<Array<SessionTreeEntry>>,
  refuse: Readonly<Record<string, string>>,
  requests: Array<{ method: string; path: string; body?: unknown }>,
): { readonly route: (body: unknown) => Response; readonly dropNext: () => void } => {
  let dropping = false;
  return {
    dropNext: () => {
      dropping = true;
    },
    route: (rawBody) => {
      const body = JSON.parse(typeof rawBody === 'string' ? rawBody : '{}') as BulkRetireBody;
      requests.push({ method: 'PATCH', path: '/sessions', body });
      if (dropping) {
        dropping = false;
        throw new TypeError('network down');
      }
      return new Response(JSON.stringify(bulkRetireAnswer(held, refuse, body)), {
        headers: { 'content-type': 'application/json' },
      });
    },
  };
};
