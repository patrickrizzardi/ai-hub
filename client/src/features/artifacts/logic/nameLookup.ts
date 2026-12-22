export type NameLookup =
  | { readonly status: 'loading' }
  | { readonly status: 'failed' }
  | { readonly status: 'known'; readonly name: string };

export type NamedThing = 'agent' | 'project';

export const knownName = (name: string): NameLookup => ({ status: 'known', name });

const nameLoading: NameLookup = { status: 'loading' };

const nameFailed: NameLookup = { status: 'failed' };

export const nameOf = (lookup: NameLookup): string | null =>
  lookup.status === 'known' ? lookup.name : null;

export const lookupInList = <Item extends { readonly id: number }>(
  list: {
    readonly data: ReadonlyArray<Item> | undefined;
    readonly isError: boolean;
  },
  id: number,
  nameOfItem: (item: Item) => string,
  nameWhenGone: string,
): NameLookup => {
  if (list.data !== undefined) {
    const item = list.data.find((candidate) => candidate.id === id);
    return knownName(item === undefined ? nameWhenGone : nameOfItem(item));
  }
  return list.isError ? nameFailed : nameLoading;
};

export const unreadNameText = (lookup: NameLookup, thing: NamedThing): string =>
  lookup.status === 'failed' ? `Couldn’t load the ${thing}` : `Loading the ${thing}…`;

export const nameText = (lookup: NameLookup, thing: NamedThing): string =>
  lookup.status === 'known' ? lookup.name : unreadNameText(lookup, thing);
