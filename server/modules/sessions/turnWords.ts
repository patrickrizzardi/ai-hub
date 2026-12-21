export const words = new Map<string, { text: string; from: string | null }>();

export const sayFor = (said: Set<string>, id: string, text: string, from: string | null): void => {
  words.set(id, { text, from });
  said.add(id);
};

export const takeWords = (id: string): { text: string; from: string | null } | undefined => {
  const kept = words.get(id);
  words.delete(id);
  return kept;
};

export const forgetWords = (ids: Array<string>): void => {
  for (const id of ids) words.delete(id);
};
