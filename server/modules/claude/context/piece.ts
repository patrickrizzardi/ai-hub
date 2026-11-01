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
 * The part's text is its body wrapped in its tag (wrapPart, platformPrompt.ts). The rest is what
 * the context breakdown (contextBreakdown.ts) needs to total what the part costs once sent, taken
 * from the same place the text is built so the two cannot drift: `entries` are the items whose
 * stored counts make up `tokens`, `fixedText` is the hub-written text in the body that has no
 * stored count (its introduction, or a line context block's whole body), `joins` is how many line
 * or paragraph breaks the body puts between its introduction and items, which `tokens` leaves out
 * too, and `tag` is the tag the body is wrapped in: the wrapper's tags and their two line breaks
 * are counted as one measured text of their own, apart from every stored count, which is of the
 * inner text.
 */
export interface ContextPiece {
  part: PromptPart;
  label: string;
  tokens: number | null;
  entries: Array<PieceEntry>;
  fixedText: string;
  tag: string;
  joins: number;
}
