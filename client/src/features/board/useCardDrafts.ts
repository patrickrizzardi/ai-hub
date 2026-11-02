import { useState } from 'react';

/** Notes being edited on a card. */
export interface NotesDraft {
  readonly text: string;
  /** The version the card was at when editing began: the one a save carries. */
  readonly base: number;
  /** The notes as they were then: what the card holds now is theirs once it differs from this. */
  readonly baseNotes: string;
}

/**
 * What the owner has typed on a card and not sent: the notes being edited and the note of a
 * rejection being written. They live with the page, per card, because the panel is keyed by card
 * and clicking another card unmounts it; coming back to the card finds them again. A save, a
 * sent rejection or a cancel drops the draft.
 */
export interface CardDrafts {
  readonly notes: (cardId: number) => NotesDraft | null;
  readonly setNotes: (cardId: number, draft: NotesDraft | null) => void;
  /**
   * The rejection note for a card's current ask (`ask` is the time it began waiting); null while
   * that ask is not being rejected. A note written for an earlier ask is never offered for a new one.
   */
  readonly rejection: (cardId: number, ask: string) => string | null;
  readonly setRejection: (cardId: number, ask: string, note: string | null) => void;
}

interface Rejection {
  readonly ask: string;
  readonly note: string;
}

const withEntry = <Value>(
  held: ReadonlyMap<number, Value>,
  cardId: number,
  value: Value | null,
): ReadonlyMap<number, Value> => {
  const next = new Map(held);
  if (value === null) {
    next.delete(cardId);
  } else {
    next.set(cardId, value);
  }
  return next;
};

export const useCardDrafts = (): CardDrafts => {
  const [notes, setNotes] = useState<ReadonlyMap<number, NotesDraft>>(new Map());
  const [rejections, setRejections] = useState<ReadonlyMap<number, Rejection>>(new Map());
  return {
    notes: (cardId) => notes.get(cardId) ?? null,
    setNotes: (cardId, draft) => setNotes((held) => withEntry(held, cardId, draft)),
    rejection: (cardId, ask) => {
      const held = rejections.get(cardId);
      return held?.ask === ask ? held.note : null;
    },
    setRejection: (cardId, ask, note) =>
      setRejections((held) => withEntry(held, cardId, note === null ? null : { ask, note })),
  };
};
