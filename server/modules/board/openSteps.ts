import type { Transaction } from 'sequelize';
import Task from '../../database/models/Task';
import TaskTodo from '../../database/models/TaskTodo';

/*
 * A card's unticked steps, read for the two rules that make ticking mechanical: the finish gate
 * (moves.ts checkedOpenSteps) and the nudge to tick when a session lands work (sessions/
 * openStepsNudge.ts).
 */

export interface OpenStep {
  stepId: number;
  text: string;
}

export interface CardWithOpenSteps {
  id: number;
  title: string;
  steps: Array<OpenStep>;
}

// The card's steps still to tick, in checklist order. O(s log s) time for s steps, one query.
export const openStepsOf = async (
  taskId: number,
  transaction?: Transaction,
): Promise<Array<OpenStep>> => {
  const rows = await TaskTodo.findAll({
    where: { taskId, done: false },
    order: [
      ['position', 'ASC'],
      ['id', 'ASC'],
    ],
    ...(transaction === undefined ? {} : { transaction }),
  });
  return rows.map((row) => ({ stepId: Number(row.id), text: row.text }));
};

/*
 * The inProgress cards this session accepted that still have unticked steps, each with them.
 * Two queries: the cards, then their open steps; O(c + s) time for c cards and s open steps.
 */
export const cardsWithOpenStepsHeldBy = async (
  userId: number,
  sessionId: string,
): Promise<Array<CardWithOpenSteps>> => {
  const cards = await Task.findAll({
    where: { userId, acceptedSessionId: sessionId, status: 'inProgress' },
    order: [['id', 'ASC']],
  });
  const held = await Promise.all(
    cards.map(async (card) => ({
      id: Number(card.id),
      title: card.title,
      steps: await openStepsOf(Number(card.id)),
    })),
  );
  return held.filter((card) => card.steps.length > 0);
};
