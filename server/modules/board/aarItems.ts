import type { AarItemKind, AarItemRef, StoredAar } from '../../../shared/validation/Aar';

interface AarItem {
  number: number;
  text: string;
  why: string | null;
  quote: string | null;
  source: string | null;
}

export interface AarSection {
  kind: AarItemKind;
  items: Array<AarItem>;
}

const numbered = <Entry>(
  entries: ReadonlyArray<Entry>,
  item: (entry: Entry) => Omit<AarItem, 'number'>,
): Array<AarItem> => entries.map((entry, index) => ({ number: index + 1, ...item(entry) }));

export const sectionsOf = (stored: StoredAar): Array<AarSection> => {
  const { answers } = stored;
  if ('wentRight' in answers) {
    return [
      {
        kind: 'wentRight',
        items: numbered(answers.wentRight, ({ what, why, quote, source }) => ({
          text: what,
          why,
          quote,
          source,
        })),
      },
    ];
  }
  return [
    {
      kind: 'cause',
      items: numbered(answers.causes, ({ cause, quote, source }) => ({
        text: cause,
        why: null,
        quote,
        source,
      })),
    },
    {
      kind: 'sustain',
      items: numbered(answers.sustain, ({ item, quote, source }) => ({
        text: item,
        why: null,
        quote,
        source,
      })),
    },
    {
      kind: 'improve',
      items: numbered(answers.improve, (text) => ({ text, why: null, quote: null, source: null })),
    },
  ];
};

export const hasItem = (stored: StoredAar, ref: AarItemRef): boolean =>
  sectionsOf(stored).some(
    (section) =>
      section.kind === ref.kind && section.items.some((item) => item.number === ref.number),
  );

export const itemLines = (stored: StoredAar): Array<string> =>
  sectionsOf(stored).flatMap((section) =>
    section.items.map((item) => `${section.kind} ${item.number}: ${item.text}`),
  );
