import type { Transaction } from 'sequelize';
import Agent from '../../database/models/Agent';
import BoardPlan from '../../database/models/BoardPlan';
import Lesson from '../../database/models/Lesson';
import LessonPlan from '../../database/models/LessonPlan';
import type { ChangeTargetKind, LessonView } from '../../../shared/validation/Lesson';
import { escapePromptText, neutralizePromptTags } from '../notes';
import { BoardError } from './errors';
import { isToDecide, publishLesson, viewOf } from './lessons';
import { fileOwnerCard } from './ownerCards';
import { inBoardTransaction } from './write';

const targetLabels: Record<ChangeTargetKind, string> = {
  planQuestion: 'Planning question',
  rule: 'Rule',
  runbook: 'Runbook',
  agent: 'Agent',
  tool: 'Tool',
  check: 'Check',
};

const lessonNotes = async (
  lesson: Lesson,
  plan: BoardPlan,
  transaction: Transaction,
): Promise<string> => {
  const writer =
    lesson.writtenByAgentId === null
      ? null
      : await Agent.findOne({
          attributes: ['name'],
          where: { id: lesson.writtenByAgentId, userId: lesson.userId },
          transaction,
        });
  const lines = [
    `Change: ${targetLabels[lesson.changeTargetKind]}: ${neutralizePromptTags(lesson.changeTarget)}`,
    `Done when: ${neutralizePromptTags(lesson.endState)}`,
    `Cause: ${neutralizePromptTags(lesson.cause)}`,
    `Applies when: ${neutralizePromptTags(lesson.appliesWhen)}`,
    ...(lesson.cost === null ? [] : [`Cost: ${neutralizePromptTags(lesson.cost)}`]),
    `Lesson: ${neutralizePromptTags(lesson.class)}`,
  ];
  return `${lines.join('\n\n')}\n\n---\nLesson #${lesson.id} from plan #${plan.id} "${escapePromptText(plan.title)}". Written by ${writer === null ? 'a deleted agent' : escapePromptText(writer.name)}.`;
};

export interface MadeCard {
  lesson: LessonView;
  card: { id: number; projectId: number; title: string };
}

export const makeLessonCard = async (
  userId: number,
  request: { id: number; version: number },
): Promise<MadeCard> => {
  const made = await inBoardTransaction(userId, async (write) => {
    const { transaction } = write;
    const lesson = await Lesson.findOne({
      where: { id: request.id, userId },
      transaction,
      lock: transaction.LOCK.UPDATE,
    });
    if (lesson === null) throw new BoardError('Lesson not found', 'notFound');
    const current = async (): Promise<LessonView> => viewOf(userId, lesson, transaction);
    if (lesson.version !== request.version) {
      throw new BoardError('This lesson changed since you loaded it', 'conflict', await current());
    }
    if (lesson.cardTaskId !== null) {
      throw new BoardError(
        `Lesson ${lesson.id} has card #${lesson.cardTaskId} already`,
        'conflict',
        await current(),
      );
    }
    if (!isToDecide(lesson)) {
      throw new BoardError(
        `Lesson ${lesson.id} is ${lesson.status}, so a card cannot be made from it`,
        'conflict',
        await current(),
      );
    }
    const from = await LessonPlan.findOne({
      where: { lessonId: lesson.id, userId, kind: 'from' },
      transaction,
    });
    const plan =
      from === null
        ? null
        : await BoardPlan.findOne({ where: { id: from.planId, userId }, transaction });
    if (plan === null) {
      throw new BoardError(`Lesson ${lesson.id} has no plan to file under`, 'invalid');
    }
    const card = await fileOwnerCard(write, {
      title: lesson.class,
      notes: await lessonNotes(lesson, plan, transaction),
      projectId: plan.projectId,
    });
    const approvedAlready = lesson.status === 'approved';
    await lesson.update(
      {
        cardTaskId: card.id,
        ...(approvedAlready
          ? {}
          : {
              status: 'approved',
              statusReason: null,
              reviewedByKind: 'owner',
              reviewedByAgentId: null,
            }),
        version: lesson.version + 1,
      },
      { transaction },
    );
    return { lesson: await current(), card, projectId: plan.projectId };
  });
  publishLesson(userId, made.lesson);
  return {
    lesson: made.lesson,
    card: { id: made.card.id, projectId: made.projectId, title: made.card.title },
  };
};
