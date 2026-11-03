// The steps a card from a plan session starts with; fast comes only with a measured need.
export const CARD_STEPS = [
  'Make it work: reach green against the exit test',
  'Make it right: clean up for simplicity and repetition, in this same task, before handing it over',
];

// A card's or plan's title is at most this long; longer is cut with an ellipsis.
export const TITLE_MAX = 300;

export const clipped = (text: string, max = TITLE_MAX): string =>
  text.length > max ? `${text.slice(0, max - 1)}…` : text;
