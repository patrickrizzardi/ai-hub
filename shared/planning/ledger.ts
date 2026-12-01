/*
 * What the hub shows with O1 and O2, worked out from text alone: which open plans look like the new
 * one (word overlap of their title and body, no search extension), and which parked board cards
 * name the areas R4 listed. The server reads the plans and the cards (server/modules/planning/
 * reads.ts); these decide what is flagged.
 */

import { SHORT_TEXT_MAX } from './answers';

// Words too common to say two plans are alike.
const STOP_WORDS = new Set(
  (
    'the and for with that this from into can now you are its not all any each when then than has ' +
    'have will but our your they them their what which who how why was were been being out one two ' +
    'use used using about over under only also more most some such per via get set new'
  ).split(' '),
);

// The distinct words of a text that can say two plans are alike: lowercased, letters and digits,
// three characters or more, not a stop word.
export const wordsOf = (text: string): Set<string> =>
  new Set(
    text
      .toLowerCase()
      .split(/[^\p{L}\p{N}]+/u)
      .filter((word) => word.length >= 3 && !STOP_WORDS.has(word)),
  );

// A plan is flagged when it shares at least OVERLAP_MIN_SHARED of the new plan's words and at least
// OVERLAP_MIN_SHARE of them. Both are a first guess, to be set from the calls leaders make.
export const OVERLAP_MIN_SHARED = 3;
export const OVERLAP_MIN_SHARE = 0.4;
// The most flags shown, highest share first.
export const OVERLAP_MAX_FLAGS = 10;
// The most open plans an overlap check reads, newest first (planning/reads.ts overlapFlags).
export const OVERLAP_CANDIDATES = 500;

export interface PlanText {
  id: number;
  title: string;
  body: string;
}

export interface Flag {
  id: number;
  title: string;
  // the new plan's words found in this plan's title or body
  shared: Array<string>;
  share: number;
}

// The plans that look like the new plan's text, highest share first.
export const similarPlans = (text: string, plans: ReadonlyArray<PlanText>): Array<Flag> => {
  const wanted = wordsOf(text);
  if (wanted.size === 0) return [];
  return plans
    .map((plan) => {
      const words = wordsOf(`${plan.title}\n${plan.body}`);
      const shared = [...wanted].filter((word) => words.has(word));
      return { id: plan.id, title: plan.title, shared, share: shared.length / wanted.size };
    })
    .filter((flag) => flag.shared.length >= OVERLAP_MIN_SHARED && flag.share >= OVERLAP_MIN_SHARE)
    .sort((a, b) => b.share - a.share || a.id - b.id)
    .slice(0, OVERLAP_MAX_FLAGS);
};

// A parked board card, as much of it as the area match and the listing read.
export interface ParkedCard {
  id: number;
  title: string;
  notes: string;
  links: ReadonlyArray<string>;
}

// How O2 lists a parked card and how the planner names it in its marks and in fromParked: the card
// number, then the title, cut to fit the answer's text limit.
export const parkedLabel = (card: Pick<ParkedCard, 'id' | 'title'>): string =>
  `#${card.id} ${card.title}`.slice(0, SHORT_TEXT_MAX).trim();

export interface Area {
  path?: string | undefined;
  system?: string | undefined;
}

/*
 * The parked cards that name one of the areas: a card names a path when its title, notes or links
 * hold the path (so a card about a file inside an area's folder names the area), and a system when
 * they hold the system's name, ignoring case.
 */
export const parkedCardsFor = (
  cards: ReadonlyArray<ParkedCard>,
  areas: ReadonlyArray<Area>,
): Array<ParkedCard> =>
  cards.filter((card) => {
    const text = `${card.title}\n${card.notes}\n${card.links.join('\n')}`;
    const lower = text.toLowerCase();
    return areas.some((area) =>
      area.path === undefined
        ? area.system !== undefined && lower.includes(area.system.toLowerCase())
        : text.includes(area.path.replace(/\/+$/u, '')),
    );
  });
