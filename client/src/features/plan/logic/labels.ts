import type { BoardPlanView, PlanLevel, PlanRigor } from '@shared/validation/Board';

/* How the Plan tab names a plan's level, style and rigor. */

const levelWords: Readonly<Record<PlanLevel, string>> = {
  strategic: 'Strategic',
  operational: 'Operational',
  tactical: 'Tactical',
};

const styleWords: Readonly<Record<string, string>> = {
  designThinking: 'Design thinking',
  preMortem: 'Pre-mortem',
  okr: 'OKR',
  rapid: 'Rapid',
  mdmp: 'MDMP',
  shapeUp: 'Shape Up',
  wardley: 'Wardley',
  research: 'Research',
  simulation: 'Simulation',
  marketing: 'Marketing',
  troopLeading: 'Troop leading',
  sprint: 'Sprint',
  spike: 'Spike',
};

const rigorWords: Readonly<Record<PlanRigor, string>> = {
  standard: 'Standard',
  precision: 'Precision',
};

export const levelWord = (plan: BoardPlanView): string | null =>
  plan.level === null ? null : levelWords[plan.level];

export const styleWord = (plan: BoardPlanView): string | null =>
  plan.style === null ? null : (styleWords[plan.style] ?? plan.style);

export const rigorWord = (plan: BoardPlanView): string => rigorWords[plan.rigor];

/**
 * "plan #18 · Operational · Rapid plan": the plan's label, if given, then whichever of level and
 * style it has.
 */
export const planKind = (plan: BoardPlanView, label: string | null): string => {
  const style = styleWord(plan);
  return [label, levelWord(plan), style === null ? 'Plan' : `${style} plan`]
    .filter((part) => part !== null)
    .join(' · ');
};

/** A rapid or other operational plan runs its cards as its phases; a strategic one its child plans. */
export const runsCardsAsPhases = (plan: BoardPlanView): boolean => plan.level !== 'strategic';

const dateWords = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short' });

/** "2 Nov". */
export const shortDate = (iso: string): string => dateWords.format(new Date(iso));
