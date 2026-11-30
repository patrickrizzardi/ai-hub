import type { NoteTrigger } from '@shared/validation/Note';

import type { Agent } from '../../library/api/types';
import type { BudgetRow, Note } from '../api/types';
import { reaches } from './notes';

/*
 * What the Budget tab, the over-budget banner and the form's impact box decide, as pure functions.
 * The hub counts the use (GET /notes/budget/overview); the page only draws it. The one thing the
 * page works out for itself is the strip, one car per always-on note, which it needs the notes for.
 * A budget of 0 is Off: no limit, so nobody is over and no line is drawn.
 */

export const BUDGET_MIN = 1;
export const BUDGET_MAX = 200_000;

/** The budget the hub stores for Off: no limit. */
export const OFF_BUDGET = 0;

/** Whether a budget limits anything: 0 is Off. */
export const hasBudget = (budgetTokens: number): boolean => budgetTokens > OFF_BUDGET;

export const isOver = (row: Pick<BudgetRow, 'budgetTokens' | 'usedTokens'>): boolean =>
  hasBudget(row.budgetTokens) && row.usedTokens > row.budgetTokens;

/** Every (agent, project) pair that is over, the biggest overage first; equal overages keep a fixed order. */
export const overRows = (rows: ReadonlyArray<BudgetRow>): Array<BudgetRow> =>
  rows
    .filter(isOver)
    .sort(
      (a, b) =>
        b.usedTokens - b.budgetTokens - (a.usedTokens - a.budgetTokens) ||
        a.agentId - b.agentId ||
        (a.projectId ?? Number.MAX_SAFE_INTEGER) - (b.projectId ?? Number.MAX_SAFE_INTEGER),
    );

/** One project's choice in the Budget tab's select. `projectId` null is "No project": global notes only. */
export interface ProjectChoice {
  readonly projectId: number | null;
  readonly budgetTokens: number;
  readonly budgetSource: BudgetRow['budgetSource'];
  readonly overCount: number;
}

/**
 * The projects the overview has rows for, with the budget in force and how many agents are over in
 * each. Projects come in id order and "No project" last. O(n log n) time, O(n) memory in the rows.
 */
export const projectChoices = (rows: ReadonlyArray<BudgetRow>): Array<ProjectChoice> => {
  const choices = new Map<number | null, ProjectChoice>();
  for (const row of rows) {
    const held = choices.get(row.projectId);
    choices.set(row.projectId, {
      projectId: row.projectId,
      budgetTokens: row.budgetTokens,
      budgetSource: row.budgetSource,
      overCount: (held?.overCount ?? 0) + Number(isOver(row)),
    });
  }
  return [...choices.values()].sort(
    (a, b) => (a.projectId ?? Number.MAX_SAFE_INTEGER) - (b.projectId ?? Number.MAX_SAFE_INTEGER),
  );
};

/** The project the tab opens on: the one with most agents over (the first, on a tie, or when none is). */
export const defaultProject = (choices: ReadonlyArray<ProjectChoice>): number | null => {
  const best = choices.reduce<ProjectChoice | undefined>(
    (leader, choice) =>
      leader === undefined || choice.overCount > leader.overCount ? choice : leader,
    undefined,
  );
  return best?.projectId ?? null;
};

/** The overrides the hub holds: the projects whose budget is their own, not the hub-wide one. */
export const overridesOf = (
  rows: ReadonlyArray<BudgetRow>,
): Array<{ readonly projectId: number; readonly tokens: number }> =>
  projectChoices(rows).flatMap((choice) =>
    choice.budgetSource === 'project' && choice.projectId !== null
      ? [{ projectId: choice.projectId, tokens: choice.budgetTokens }]
      : [],
  );

/** A budget as the owner typed it: a whole number from 1 to 200,000, or the words why not. */
export const parseBudget = (
  text: string,
): { readonly tokens: number } | { readonly error: string } => {
  const typed = text.trim().replaceAll(',', '');
  const tokens = Number(typed);
  if (/^\d+$/.test(typed) && tokens >= BUDGET_MIN && tokens <= BUDGET_MAX) {
    return { tokens };
  }
  return { error: 'Must be a whole number from 1 to 200,000' };
};

// ---- the strip: one car per always-on note an agent loads in a project ----

/** Who shares the note with the agent; it sets the car's grey. */
export type CarKind = 'all' | 'role' | 'own';

export interface Car {
  readonly note: Note;
  readonly kind: CarKind;
  /** The header tokens; null while the count worker has not measured the note. It is never drawn as 0. */
  readonly tokens: number | null;
  /** The running total of measured cars, this one included, is past the budget. */
  readonly past: boolean;
}

const kindOf = (note: Note): CarKind => {
  if (note.share === 'all') {
    return 'all';
  }
  return note.share === 'role' ? 'role' : 'own';
};

const kindRank: Record<CarKind, number> = { all: 0, role: 1, own: 2 };

/**
 * The always-on notes `agent` loads in a project (`null`: a session with no project, so global
 * notes only), in the strip's order: every agent's, then its roles', then its own, the oldest
 * confirmation first within each. A car is past the budget once the measured tokens up to and
 * including it exceed it. O(n log n) time, O(n) memory in the notes.
 */
export const carsOf = (
  notes: ReadonlyArray<Note>,
  agent: Agent,
  projectId: number | null,
  budgetTokens: number,
): Array<Car> => {
  const loaded = notes
    .filter(
      (note) =>
        note.archivedAt === null &&
        note.trigger === 'ALWAYS' &&
        reaches(note, agent) &&
        (note.projectId === null || note.projectId === projectId),
    )
    .sort(
      (a, b) =>
        kindRank[kindOf(a)] - kindRank[kindOf(b)] ||
        Date.parse(a.lastConfirmedAt) - Date.parse(b.lastConfirmedAt) ||
        a.id - b.id,
    );
  let running = 0;
  return loaded.map((note) => {
    running += note.headerTokens ?? 0;
    return {
      note,
      kind: kindOf(note),
      tokens: note.headerTokens,
      past: hasBudget(budgetTokens) && note.headerTokens !== null && running > budgetTokens,
    };
  });
};

/** The tokens the strip's full width stands for: the budget or the highest use, whichever is larger, plus 8%. */
export const stripScale = (budgetTokens: number, highestUse: number): number =>
  Math.max(budgetTokens, highestUse, 1) * 1.08;

// ---- the form's impact box: what the note being written does to the agents' budgets ----

/** The part of a note's draft that the budget reads. */
export interface ImpactDraft {
  readonly agentId: number | null;
  readonly title: string;
  readonly readWhenLine: string;
  readonly share: Note['share'];
  readonly roleIds: ReadonlyArray<number>;
  readonly projectId: number | null;
  readonly trigger: NoteTrigger;
}

export interface ImpactLine {
  readonly agentId: number;
  readonly projectId: number | null;
  readonly before: number;
  readonly after: number;
  readonly budgetTokens: number;
}

export interface Impact {
  /** The header the note would have: the hub's count when the text is unchanged, else about a quarter of its characters. */
  readonly headerTokens: number;
  /** The agents whose use changes. */
  readonly agentCount: number;
  /** Every changed (agent, project) pair, the use before and after. */
  readonly lines: ReadonlyArray<ImpactLine>;
  /** The pairs the note pushes past a budget that were under it. */
  readonly pushedOver: ReadonlyArray<ImpactLine>;
}

/** The hub counts tokens with a model's tokenizer; about one per four characters is close enough to warn. */
export const approximateHeaderTokens = (title: string, readWhenLine: string): number =>
  Math.ceil(`${title}\n${readWhenLine}`.length / 4);

const countsFor = (
  note: Pick<Note, 'agentId' | 'share' | 'roleIds' | 'projectId'>,
  agent: Agent,
  row: BudgetRow,
): boolean => reaches(note, agent) && (note.projectId === null || note.projectId === row.projectId);

/**
 * What saving the draft does to every agent's use: the note's current header (when it is a live
 * always-on note, and measured) comes off and the draft's goes on, for each (agent, project) pair
 * the note reaches. Null until an agent is picked. O(rows × agents) time, O(rows) memory.
 */
export const impactOf = (
  draft: ImpactDraft,
  existing: Note | null,
  rows: ReadonlyArray<BudgetRow>,
  agents: ReadonlyArray<Agent>,
): Impact | null => {
  if (draft.agentId === null) {
    return null;
  }
  const owner = draft.agentId;
  const unchanged =
    existing !== null &&
    existing.title === draft.title &&
    existing.readWhen === draft.readWhenLine &&
    existing.headerTokens !== null;
  const headerTokens =
    unchanged && existing.headerTokens !== null
      ? existing.headerTokens
      : approximateHeaderTokens(draft.title, draft.readWhenLine);
  const lines: Array<ImpactLine> = [];
  for (const row of rows) {
    const agent = agents.find((one) => one.id === row.agentId);
    if (agent === undefined) {
      continue;
    }
    const removed =
      existing !== null &&
      existing.archivedAt === null &&
      existing.trigger === 'ALWAYS' &&
      countsFor(existing, agent, row)
        ? (existing.headerTokens ?? 0)
        : 0;
    const added =
      draft.trigger === 'ALWAYS' &&
      countsFor(
        {
          agentId: owner,
          share: draft.share,
          roleIds: [...draft.roleIds],
          projectId: draft.projectId,
        },
        agent,
        row,
      )
        ? headerTokens
        : 0;
    if (added !== removed) {
      lines.push({
        agentId: row.agentId,
        projectId: row.projectId,
        before: row.usedTokens,
        after: row.usedTokens - removed + added,
        budgetTokens: row.budgetTokens,
      });
    }
  }
  return {
    headerTokens,
    agentCount: new Set(lines.map((line) => line.agentId)).size,
    lines,
    pushedOver: lines.filter(
      (line) =>
        hasBudget(line.budgetTokens) &&
        line.after > line.budgetTokens &&
        line.before <= line.budgetTokens,
    ),
  };
};
