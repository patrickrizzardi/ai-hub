/**
 * A blocked reason on one line of a card or a list, without its markdown marks: the reason is
 * written as markdown (bold lead-ins, bullets, numbered items) and read in full in the card's
 * panel, so a place with room for one line shows the words and drops the marks. Lines are joined
 * with " · ", and the caller clamps the result.
 */
export const reasonPreview = (reason: string | null): string =>
  (reason ?? '')
    .split('\n')
    .map((line) =>
      line
        .replace(/^\s*(?:>\s*)*(?:#{1,6}\s+|[-*+]\s+|\d+[.)]\s+)/u, '')
        .replace(/!?\[([^\]]*)\]\([^)]*\)/gu, '$1')
        .replace(/(\*\*|__|`)/gu, '')
        .replace(/(^|\s)[*_](\S[^*_]*)[*_](?=\s|$)/gu, '$1$2')
        .trim(),
    )
    .filter((line) => line !== '')
    .join(' · ');
