import { foundIn } from './brainstorm';
import { duplicate, given } from './listChecks';
import type { FoundationAnswer, SpikesAnswer } from './rapid';

/*
 * The O7 checks (shared/planning/rapid.ts re-exports them): which unproven O6 seams need a spike,
 * and whether the spikes and cuts of an O7 answer cover every R6 unknown and unproven seam.
 */

// The O6 seams that are unproven, by name; each needs a spike.
export const unprovenSeams = (foundation: FoundationAnswer | undefined): Array<string> =>
  (foundation?.seams ?? []).filter((seam) => seam.unproven === true).map((seam) => seam.seam);

interface SpikeNeeds {
  unknowns: number;
  seams: ReadonlyArray<string>;
  // the owner's notes on the unknowns and spikes card, which a spike they asked for quotes
  ownerNotes?: ReadonlyArray<string>;
}

type Spike = SpikesAnswer['spikes'][number];
type Cut = NonNullable<SpikesAnswer['cut']>[number];

// One spike's own problems: what it covers exists, and its exit questions are questions.
const spikeProblem = (spike: Spike, needs: SpikeNeeds): string | null => {
  if (given(spike.covers, ['unknown', 'seam', 'owner']) !== 1) {
    return `Spike ${spike.key} needs covers with exactly one of unknown (its number in R6), seam (its name in O6) or owner (the owner's words asking for it)`;
  }
  const { unknown, seam, owner } = spike.covers;
  if (unknown !== undefined && unknown > needs.unknowns) {
    return `Spike ${spike.key} covers unknown ${unknown}, and R6 lists ${needs.unknowns}`;
  }
  if (seam !== undefined && !needs.seams.includes(seam)) {
    return `Spike ${spike.key} covers seam "${seam}", which is not an unproven seam in O6`;
  }
  if (owner !== undefined && !(needs.ownerNotes ?? []).some((note) => foundIn(note, owner))) {
    return `Spike ${spike.key} covers owner "${owner}", which is not in the owner's notes on the unknowns and spikes card: copy their words exactly`;
  }
  const notQuestion = spike.exitQuestions.find((question) => !question.trim().endsWith('?'));
  return notQuestion === undefined
    ? null
    : `Spike ${spike.key}'s exit question "${notQuestion}" is not a question: end it with a question mark`;
};

// One cut's problems: it names one unknown or seam that exists.
const cutProblem = (cut: Cut, needs: SpikeNeeds): string | null => {
  if (given(cut, ['unknown', 'seam']) !== 1) {
    return 'Each cut needs exactly one of unknown (its number in R6) or seam (its name in O6)';
  }
  if (cut.unknown !== undefined && cut.unknown > needs.unknowns) {
    return `The cut names unknown ${cut.unknown}, and R6 lists ${needs.unknowns}`;
  }
  return cut.seam !== undefined && !needs.seams.includes(cut.seam)
    ? `The cut names seam "${cut.seam}", which is not an unproven seam in O6`
    : null;
};

// Whether a need (`name`) is spiked or cut, exactly one of the two.
const coverProblem = (name: string, spiked: boolean, cut: boolean): string | null => {
  if (spiked && cut) return `${name} is both spiked and cut: do one`;
  return spiked || cut
    ? null
    : `${name} has no spike: every one gets a spike, or is cut with why for the owner to see`;
};

/*
 * O7: every R6 unknown (1 to `unknowns`) and every unproven seam has a spike or is cut with why,
 * never both; each spike covers one that exists, or what the owner asked for in their own words
 * (found in `ownerNotes`, their notes on the unknowns and spikes card); keys are unique, and each
 * exit question is a question.
 */
export const spikesProblem = (answer: SpikesAnswer, needs: SpikeNeeds): string | null => {
  const twice = duplicate(answer.spikes.map((spike) => spike.key));
  if (twice !== null) return `Spike key ${twice} is used twice`;
  const cuts = answer.cut ?? [];
  const own = [
    ...answer.spikes.map((spike) => spikeProblem(spike, needs)),
    ...cuts.map((cut) => cutProblem(cut, needs)),
  ].find((why) => why !== null);
  if (own !== undefined) return own;
  for (let unknown = 1; unknown <= needs.unknowns; unknown += 1) {
    const why = coverProblem(
      `R6 unknown ${unknown}`,
      answer.spikes.some((spike) => spike.covers.unknown === unknown),
      cuts.some((entry) => entry.unknown === unknown),
    );
    if (why !== null) return why;
  }
  for (const seam of needs.seams) {
    const why = coverProblem(
      `Unproven seam "${seam}"`,
      answer.spikes.some((spike) => spike.covers.seam === seam),
      cuts.some((entry) => entry.seam === seam),
    );
    if (why !== null) return why;
  }
  return null;
};
