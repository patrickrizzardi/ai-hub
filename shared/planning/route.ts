import * as v from 'valibot';
import type { PlanLevel, PlanStyle } from '../validation/Board';
import {
  AreasAnswerSchema,
  KindAnswerSchema,
  ObjectiveAnswerSchema,
  StoredHardToUndoSchema,
  UnknownsAnswerSchema,
} from './answers';
import type { WorkKind } from './answers';

/*
 * Where the routing answers send the work (.claude/plans/planning-tool-decisions.md, "Routing
 * questions", Route), checked in this order:
 *  - goal: R1's kind is a goal, a number to reach by a date: the strategic sequence, which writes a
 *    parent plan with lines of effort (shared/planning/strategic.ts);
 *  - strategic: the problem is unclear, or the objective names several deliverables (R2);
 *  - mdmp: large (LARGE_AREAS areas or more, or LARGE_AGENTS agents or more, R4) and hard to undo
 *    (R5 lists anything);
 *  - card: one area, one agent, no unknowns and nothing hard to undo: no plan, one card worked with
 *    troop leading procedures;
 *  - otherwise operational, in the style R1's kind picks: rapid for a build, research for a
 *    question, simulation for a simulation, marketing for a campaign.
 * The card, rapid and goal are built; any other route is recorded as where the work would have gone,
 * and the session is offered rapid operational instead (sequences.ts R7). An unclear problem or
 * several deliverables still route to the unbuilt strategic styles (design thinking and the rest):
 * only a stated goal reaches the strategic sequence.
 *
 * The decisions doc names "large" without a number; LARGE_AREAS and LARGE_AGENTS are a first
 * guess, to be set from the reference class once routed plans exist.
 */

export const LARGE_AREAS = 6;
export const LARGE_AGENTS = 4;

export const routes = [
  'card',
  'goal',
  'rapid',
  'research',
  'simulation',
  'marketing',
  'mdmp',
  'strategic',
] as const;

export type Route = (typeof routes)[number];

export interface Routed {
  route: Route;
  level: PlanLevel;
  // the plan style the route uses; null for strategic, whose style the owner picks
  style: PlanStyle | null;
  // whether the hub has the sequence for it
  built: boolean;
}

const OPERATIONAL: Record<Exclude<WorkKind, 'goal'>, Route & PlanStyle> = {
  build: 'rapid',
  question: 'research',
  simulate: 'simulation',
  campaign: 'marketing',
};

const BUILT: ReadonlyArray<Route> = ['card', 'rapid', 'goal'];

const routed = (route: Route, level: PlanLevel, style: PlanStyle | null): Routed => ({
  route,
  level,
  style,
  built: BUILT.includes(route),
});

// What the route reads from the routing answers, or null while one of them has no valid answer.
const routingFacts = (
  answered: Readonly<Record<string, unknown>>,
): {
  kind: WorkKind;
  deliverables: number;
  unclear: boolean;
  areas: number;
  agents: number;
  hardToUndo: boolean;
  unknowns: boolean;
} | null => {
  const kind = v.safeParse(KindAnswerSchema, answered['R1']);
  const objective = v.safeParse(ObjectiveAnswerSchema, answered['R2']);
  const size = v.safeParse(AreasAnswerSchema, answered['R4']);
  const hard = v.safeParse(StoredHardToUndoSchema, answered['R5']);
  const unknowns = v.safeParse(UnknownsAnswerSchema, answered['R6']);
  if (!kind.success || !objective.success || !size.success || !hard.success || !unknowns.success) {
    return null;
  }
  return {
    kind: kind.output.kind,
    deliverables: objective.output.deliverables?.length ?? 0,
    unclear: objective.output.unclear !== undefined,
    areas: size.output.areas.length,
    agents: size.output.agents,
    hardToUndo: (hard.output.items?.length ?? 0) > 0,
    unknowns: (unknowns.output.items?.length ?? 0) > 0,
  };
};

// The route for the answers given so far, or null while R1, R2, R4, R5 or R6 has no valid answer.
export const routeOf = (answered: Readonly<Record<string, unknown>>): Routed | null => {
  const facts = routingFacts(answered);
  if (facts === null) return null;
  if (facts.kind === 'goal') return routed('goal', 'strategic', 'strategic');
  if (facts.unclear || facts.deliverables > 1) return routed('strategic', 'strategic', null);
  const large = facts.areas >= LARGE_AREAS || facts.agents >= LARGE_AGENTS;
  if (large && facts.hardToUndo) return routed('mdmp', 'operational', 'mdmp');
  if (facts.areas === 1 && facts.agents === 1 && !facts.unknowns && !facts.hardToUndo) {
    return routed('card', 'tactical', 'troopLeading');
  }
  const style = OPERATIONAL[facts.kind];
  return routed(style, 'operational', style);
};
