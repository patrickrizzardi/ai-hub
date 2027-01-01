import type { BoardPlanView, PlanLevel } from '@shared/validation/Board';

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

export const levelWord = (plan: BoardPlanView): string | null =>
  plan.level === null ? null : levelWords[plan.level];

const styleWord = (plan: BoardPlanView): string | null =>
  plan.style === null ? null : (styleWords[plan.style] ?? plan.style);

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

export const deliversOf = (plan: BoardPlanView): string => {
  const stripped = plan.title.replace(/^you can now\s+/i, '');
  return `${stripped.charAt(0).toUpperCase()}${stripped.slice(1)}`;
};

export const headlineOf = (plan: BoardPlanView): { text: string; written: boolean } =>
  plan.intent === null
    ? { text: deliversOf(plan), written: false }
    : { text: plan.intent, written: true };

const dateWords = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short' });

/** "2 Nov". */
export const shortDate = (iso: string): string => dateWords.format(new Date(iso));
