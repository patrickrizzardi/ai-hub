export const deliveredMessageKey = (messageId: string): string => `message-${messageId}`;

interface Keyed {
  readonly key: string;
  readonly index?: number;
}

export const withUniqueKeys = <Row extends Keyed>(rows: ReadonlyArray<Row>): Array<Row> => {
  const used = new Set<string>();
  return rows.map((row) => {
    if (!used.has(row.key)) {
      used.add(row.key);
      return row;
    }
    const key = `m${row.index ?? 0}`;
    used.add(key);
    return { ...row, key };
  });
};

const blockKey = (messageKey: string, kind: 'thinking' | 'say', ordinal: number): string =>
  `${messageKey}/${kind}-${ordinal}`;

export type RowIdentity =
  | { readonly role: 'message'; readonly id: string | undefined }
  | { readonly role: 'block'; readonly kind: 'thinking' | 'say' }
  | { readonly role: 'named'; readonly key: string }
  | { readonly role: 'other' };

export const withStableKeys = <Row extends { readonly key: string }>(
  rows: ReadonlyArray<Row>,
  identityOf: (row: Row) => RowIdentity,
): Array<Row> => {
  const used = new Set<string>();
  const claim = (preferred: string, own: string): string => {
    let key = used.has(preferred) ? own : preferred;
    for (let suffix = 2; used.has(key); suffix += 1) {
      key = `${own}#${suffix}`;
    }
    used.add(key);
    return key;
  };
  let messageKey: string | undefined = undefined;
  let ordinals = { thinking: 0, say: 0 };
  return rows.map((row) => {
    const identity = identityOf(row);
    if (identity.role === 'message') {
      messageKey = identity.id === undefined ? undefined : deliveredMessageKey(identity.id);
      ordinals = { thinking: 0, say: 0 };
      return { ...row, key: claim(row.key, row.key) };
    }
    if (identity.role === 'named') {
      return { ...row, key: claim(identity.key, row.key) };
    }
    if (identity.role === 'block' && messageKey !== undefined) {
      const ordinal = ordinals[identity.kind];
      ordinals[identity.kind] += 1;
      return { ...row, key: claim(blockKey(messageKey, identity.kind, ordinal), row.key) };
    }
    return { ...row, key: claim(row.key, row.key) };
  });
};
