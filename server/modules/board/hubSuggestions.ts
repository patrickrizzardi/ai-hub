import { Op, QueryTypes } from 'sequelize';
import type { Transaction } from 'sequelize';
import { sequelize } from '../../database/models';
import Agent from '../../database/models/Agent';
import HubSuggestion from '../../database/models/HubSuggestion';
import Task from '../../database/models/Task';
import {
  HUB_SUGGESTION_OPEN_CAP,
  OWNER_SUGGESTION_MOVES,
  hubSuggestionKindLabels,
} from '../../../shared/validation/HubSuggestion';
import type {
  HubSuggestionCard,
  HubSuggestionFile,
  HubSuggestionStatus,
  HubSuggestionUpdate,
  HubSuggestionView,
} from '../../../shared/validation/HubSuggestion';
import { escapePromptText, neutralizePromptTags } from '../notes/promptText';
import { publishRowUpdated } from '../library/rowUpdated';
import { BoardError } from './errors';
import { insertTask } from './tasks';
import { inBoardTransaction } from './write';

/*
 * Hub suggestions (shared/validation/HubSuggestion.ts has the shapes, the statuses and the routes).
 *
 * file: an agent writes one suggestion as open. The agent's own open suggestions are counted under
 * an advisory lock on the agent, so two filed at once cannot both take the last place of the cap
 * (HUB_SUGGESTION_OPEN_CAP); a further one is refused with a message that tells the agent to wait.
 * The user, agent and session come from the run, never from the input.
 *
 * move: the owner archives an open suggestion with a reason or reopens an archived one, against the
 * version they read. A stale version, or a move the status cannot take, is a 409 with the current
 * suggestion.
 *
 * fileCard: the owner makes a card from an open suggestion. The card (insertTask, as the owner's
 * POST /tasks makes one, in the named project's backlog, on no plan) and the suggestion's move to
 * filed with the card's id are one transaction, so a suggestion is never filed without its card or
 * the other way round. The suggestion is an agent's text and so untrusted: in the card, the title
 * and the body have the hub's prompt tags neutralised as a note's body does, and the attribution
 * line is escaped (notes/promptText.ts), since agents read cards. The title is not fully escaped:
 * a card's title is shown as plain text, so an escaped ampersand would show as typed.
 *
 * Every write publishes the suggestion as a rowUpdated `hubSuggestion` once its transaction has
 * committed. Nothing here deletes a suggestion.
 */

export interface SuggestionWriter {
  agentId: number;
  sessionId: string;
}

const publish = (userId: number, row: HubSuggestionView): void => {
  publishRowUpdated(userId, { type: 'rowUpdated', kind: 'hubSuggestion', row });
};

// The suggestions as views, in the order given, with the project of each one's card read once.
const viewsOf = async (
  userId: number,
  suggestions: ReadonlyArray<HubSuggestion>,
  transaction?: Transaction,
): Promise<Array<HubSuggestionView>> => {
  const taskIds = suggestions.flatMap(({ taskId }) => (taskId === null ? [] : [taskId]));
  const cards =
    taskIds.length === 0
      ? []
      : await Task.findAll({
          attributes: ['id', 'projectId'],
          where: { userId, id: { [Op.in]: taskIds } },
          ...(transaction === undefined ? {} : { transaction }),
        });
  return suggestions.map((suggestion) => ({
    id: suggestion.id,
    userId: suggestion.userId,
    agentId: suggestion.agentId,
    sessionId: suggestion.sessionId,
    kind: suggestion.kind,
    title: suggestion.title,
    body: suggestion.body,
    targetTool: suggestion.targetTool,
    status: suggestion.status,
    statusReason: suggestion.statusReason,
    taskId: suggestion.taskId,
    taskProjectId: cards.find((card) => card.id === suggestion.taskId)?.projectId ?? null,
    version: suggestion.version,
    createdAt: suggestion.createdAt.toISOString(),
    updatedAt: suggestion.updatedAt.toISOString(),
  }));
};

const viewOf = async (
  userId: number,
  suggestion: HubSuggestion,
  transaction?: Transaction,
): Promise<HubSuggestionView> => {
  const [view] = await viewsOf(userId, [suggestion], transaction);
  if (view === undefined) throw new Error('A hub suggestion has no view');
  return view;
};

export const fileSuggestion = async (
  userId: number,
  writer: SuggestionWriter,
  input: HubSuggestionFile,
): Promise<HubSuggestionView> => {
  const view = await sequelize.transaction(async (transaction) => {
    await sequelize.query(`SELECT pg_advisory_xact_lock(hashtext('hubSuggestions'), :agentId)`, {
      replacements: { agentId: writer.agentId },
      type: QueryTypes.SELECT,
      transaction,
    });
    const open = await HubSuggestion.count({
      where: { userId, agentId: writer.agentId, status: 'open' },
      transaction,
    });
    if (open >= HUB_SUGGESTION_OPEN_CAP) {
      throw new BoardError(
        `You already have ${HUB_SUGGESTION_OPEN_CAP} open hub suggestions, which is the most an agent may hold. The owner reads them on the Lessons page's Hub suggestions tab and archives or files them; wait until they have, then suggest again. A one-off slip belongs on a card instead.`,
        'invalid',
      );
    }
    const suggestion = await HubSuggestion.create(
      {
        userId,
        agentId: writer.agentId,
        sessionId: writer.sessionId,
        kind: input.kind,
        title: input.title,
        body: input.body,
        targetTool: input.targetTool ?? null,
      },
      { transaction },
    );
    return viewOf(userId, suggestion, transaction);
  });
  publish(userId, view);
  return view;
};

const lockOwn = async (
  userId: number,
  id: number,
  transaction: Transaction,
): Promise<HubSuggestion> => {
  const suggestion = await HubSuggestion.findOne({
    where: { id, userId },
    transaction,
    lock: transaction.LOCK.UPDATE,
  });
  if (suggestion === null) throw new BoardError('Hub suggestion not found', 'notFound');
  return suggestion;
};

// A stale version is a 409 with the suggestion as it is now.
const assertVersion = async (
  userId: number,
  suggestion: HubSuggestion,
  version: number,
  transaction: Transaction,
): Promise<void> => {
  if (suggestion.version !== version) {
    throw new BoardError(
      'This suggestion changed since you loaded it',
      'conflict',
      await viewOf(userId, suggestion, transaction),
    );
  }
};

export const updateSuggestion = async (
  userId: number,
  id: number,
  update: HubSuggestionUpdate,
): Promise<HubSuggestionView> => {
  const view = await sequelize.transaction(async (transaction) => {
    const suggestion = await lockOwn(userId, id, transaction);
    await assertVersion(userId, suggestion, update.version, transaction);
    const moves = OWNER_SUGGESTION_MOVES[suggestion.status] ?? [];
    if (!moves.includes(update.status)) {
      throw new BoardError(
        `Suggestion ${id} is ${suggestion.status}, so it cannot be moved to ${update.status}`,
        'conflict',
        await viewOf(userId, suggestion, transaction),
      );
    }
    await suggestion.update(
      {
        status: update.status,
        statusReason: update.status === 'archived' ? (update.reason ?? null) : null,
        version: suggestion.version + 1,
      },
      { transaction },
    );
    return viewOf(userId, suggestion, transaction);
  });
  publish(userId, view);
  return view;
};

// The card's notes: the suggestion's text, then the line saying where it came from.
const cardNotes = async (suggestion: HubSuggestion, transaction: Transaction): Promise<string> => {
  const agent =
    suggestion.agentId === null
      ? null
      : await Agent.findOne({
          attributes: ['name'],
          where: { id: suggestion.agentId, userId: suggestion.userId },
          transaction,
        });
  const parts = [
    `Kind: ${hubSuggestionKindLabels[suggestion.kind]}`,
    ...(suggestion.targetTool === null
      ? []
      : [`Target tool: ${escapePromptText(suggestion.targetTool)}`]),
    `Suggested by: ${agent === null ? 'a deleted agent' : escapePromptText(agent.name)}`,
  ];
  return `${neutralizePromptTags(suggestion.body)}\n\n---\nHub suggestion #${suggestion.id}. ${parts.join('. ')}.`;
};

export const fileSuggestionCard = async (
  userId: number,
  id: number,
  request: HubSuggestionCard,
): Promise<HubSuggestionView> => {
  const view = await inBoardTransaction(userId, async (write) => {
    const { transaction } = write;
    const suggestion = await lockOwn(userId, id, transaction);
    await assertVersion(userId, suggestion, request.version, transaction);
    if (suggestion.status !== 'open') {
      throw new BoardError(
        `Suggestion ${id} is ${suggestion.status}, so a card cannot be made from it`,
        'conflict',
        await viewOf(userId, suggestion, transaction),
      );
    }
    const card = await insertTask(
      write,
      { kind: 'owner' },
      {
        title: neutralizePromptTags(suggestion.title),
        notes: await cardNotes(suggestion, transaction),
        projectId: request.projectId,
      },
    );
    await suggestion.update(
      { status: 'filed', statusReason: null, taskId: card.id, version: suggestion.version + 1 },
      { transaction },
    );
    return viewOf(userId, suggestion, transaction);
  });
  publish(userId, view);
  return view;
};

// The user's suggestions, newest first.
export const findSuggestions = async (
  userId: number,
  filter: { status?: HubSuggestionStatus | undefined },
): Promise<Array<HubSuggestionView>> => {
  const suggestions = await HubSuggestion.findAll({
    where: { userId, ...(filter.status === undefined ? {} : { status: filter.status }) },
    order: [
      ['createdAt', 'DESC'],
      ['id', 'DESC'],
    ],
  });
  return viewsOf(userId, suggestions);
};

export const findSuggestion = async (userId: number, id: number): Promise<HubSuggestionView> => {
  const suggestion = await HubSuggestion.findOne({ where: { id, userId } });
  if (suggestion === null) throw new BoardError('Hub suggestion not found', 'notFound');
  return viewOf(userId, suggestion);
};
