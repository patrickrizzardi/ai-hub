/*
 * A spike card's notes carry its prediction and its time box (planning/rapid.ts spikeInput writes
 * them with these two builders), and the board reads them back from the notes: accept_task states the
 * box and the fallback, and read_task shows the findings (the card's claims) beside the prediction.
 * The builder and the reader live together so a change to one line cannot leave the other behind.
 * A card whose notes hold no prediction line is not a spike.
 */

// The start of the history line the hub writes when a spike's time box runs out (triggers.ts); the
// after action review counts the cards carrying it (aar.ts).
export const TIME_BOX_HIT_NOTE = 'Time box hit';

export const predictedLine = (predicted: string): string =>
  `**Predicted answer**, written before it starts: ${predicted}`;

export const timeBoxLine = (minutes: number, fallback: string): string =>
  `**Time box**: ${minutes} minutes. When it runs out, take the fallback: ${fallback}`;

const PREDICTED = /^\*\*Predicted answer\*\*, written before it starts: (.*)$/m;
const TIME_BOX = /^\*\*Time box\*\*: (\d+) minutes\. When it runs out, take the fallback: (.*)$/m;

export interface SpikeFacts {
  predicted: string;
  // null when the notes carry no time box line (edited away)
  timeBoxMinutes: number | null;
  fallback: string | null;
}

export const spikeOf = (notes: string): SpikeFacts | null => {
  const predicted = PREDICTED.exec(notes)?.[1];
  if (predicted === undefined) return null;
  const box = TIME_BOX.exec(notes);
  return {
    predicted,
    timeBoxMinutes: box === null ? null : Number(box[1]),
    fallback: box?.[2] ?? null,
  };
};
