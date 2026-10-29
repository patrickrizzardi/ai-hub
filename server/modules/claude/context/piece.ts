import type { PromptPart } from '../platformPrompt';

// One runbook or rule inside a piece, with the stored count it contributes (null while unmeasured).
export interface PieceEntry {
  id: number;
  name: string;
  tokens: number | null;
}

/*
 * One injected piece: the part that is sent, a label a UI can show, and its token count taken
 * from stored count columns (null while any of them is unmeasured). Each injection kind's file
 * says exactly which stored counts its `tokens` is made of.
 *
 * The rest is what the context breakdown (contextBreakdown.ts) needs to total what the part costs
 * once sent, taken from the same place the text is built so the two cannot drift: `entries` are
 * the items whose stored counts make up `tokens`, `fixedText` is the hub-written text in the part
 * that has no stored count (its introduction), and `joins` is how many line or paragraph breaks
 * the part puts between its introduction and items, which `tokens` leaves out too.
 */
export interface ContextPiece {
  part: PromptPart;
  label: string;
  tokens: number | null;
  entries: Array<PieceEntry>;
  fixedText: string;
  joins: number;
}
