import { NO_VERIFY_LENS } from '../../../shared/validation/Board';
import type { TaskCreate, TaskFields } from '../../../shared/validation/Board';
import type Task from '../../database/models/Task';
import TaskEvent from '../../database/models/TaskEvent';
import TaskVerification from '../../database/models/TaskVerification';
import { BoardError } from './errors';
import { allowedVerifiers, startRound } from './verify';
import type { Actor, Write } from './write';

/*
 * The lenses a lead sets on a card with create_task or update_task (tasks.verifyLenses). A lens is
 * the verifierLens of an agent the card's plan (else the org) allows to verify (verify.ts
 * allowedVerifiers); any other name is refused with the valid list. A card finished with done
 * criteria and no lenses is verified under the default lenses (verify.ts verifiersOf).
 */

export interface CheckedLenses {
  lenses: Array<string>;
  // set exactly when lenses is [NO_VERIFY_LENS]
  noneReason: string | null;
}

const NEEDS_LENSES =
  'Pick the lenses whose standard applies to what this card changes. Only a card with nothing to review (a fact-finding job, a measurement) takes ["none"], with verifyNoneReason saying why';

/*
 * The lenses a card is given: each the lens of an allowed verifier (deduplicated), or exactly
 * ["none"] with a reason. Anything else is 'invalid', with the valid lenses named. An empty list is
 * a refusal too: a card's lenses are always a decision.
 */
export const checkedLenses = async (
  write: Write,
  planId: number | null,
  given: { lenses: ReadonlyArray<string> | undefined; noneReason: string | undefined },
): Promise<CheckedLenses> => {
  const valid = [
    ...new Set(
      (await allowedVerifiers(write.userId, planId, write.transaction)).map(
        (verifier) => verifier.lens,
      ),
    ),
  ];
  const offered = `Valid lenses: ${valid.length === 0 ? 'none are offered (no verifier agent is allowed)' : valid.join(', ')}`;
  const lenses = [...new Set(given.lenses ?? [])];
  if (lenses.length === 0) {
    throw new BoardError(`A card needs verifyLenses. ${NEEDS_LENSES}. ${offered}`, 'invalid');
  }
  const reason = given.noneReason?.trim() ?? '';
  if (lenses.includes(NO_VERIFY_LENS)) {
    if (lenses.length > 1) {
      throw new BoardError(
        `"${NO_VERIFY_LENS}" cannot be combined with another lens. ${offered}`,
        'invalid',
      );
    }
    if (reason === '') {
      throw new BoardError(
        `"${NO_VERIFY_LENS}" needs verifyNoneReason, the reason nothing on this card needs review`,
        'invalid',
      );
    }
    return { lenses, noneReason: reason };
  }
  if (reason !== '') {
    throw new BoardError(
      `verifyNoneReason goes only with verifyLenses ["${NO_VERIFY_LENS}"]`,
      'invalid',
    );
  }
  const unknown = lenses.filter((lens) => !valid.includes(lens));
  if (unknown.length > 0) {
    throw new BoardError(
      `verifyLenses names ${unknown.map((lens) => `"${lens}"`).join(', ')}, which no allowed verifier carries. ${NEEDS_LENSES}. ${offered}`,
      'invalid',
    );
  }
  return { lenses, noneReason: null };
};

export interface Decided {
  lenses: Array<string> | undefined;
  noneReason: string | null;
}

// The lenses a new card is made with. create_task's card decides them (lensesRequired), as does any
// card given some; a plan's cards bring theirs (checked at its commit), and the rest have none set.
export const newCardLenses = async (
  write: Write,
  input: Pick<TaskCreate, 'planId' | 'verifyLenses' | 'verifyNoneReason'>,
  filedBy:
    | {
        verifyLenses?: ReadonlyArray<string> | undefined;
        verifyNoneReason?: string | undefined;
        lensesRequired?: boolean | undefined;
      }
    | undefined,
): Promise<Decided> => {
  if (filedBy?.verifyLenses !== undefined) {
    return { lenses: [...filedBy.verifyLenses], noneReason: filedBy.verifyNoneReason ?? null };
  }
  if (filedBy?.lensesRequired !== true && input.verifyLenses === undefined) {
    return { lenses: undefined, noneReason: null };
  }
  return checkedLenses(write, input.planId ?? null, {
    lenses: input.verifyLenses,
    noneReason: input.verifyNoneReason,
  });
};

// The lenses an edit sets on the card (the plan it will be on counted), or none when it names none.
export const editedLenses = async (
  write: Write,
  task: Task,
  input: Pick<TaskFields, 'planId' | 'verifyLenses' | 'verifyNoneReason'>,
): Promise<Decided> => {
  if (input.verifyLenses === undefined) {
    if (input.verifyNoneReason !== undefined) {
      throw new BoardError('verifyNoneReason goes with verifyLenses ["none"]', 'invalid');
    }
    return { lenses: undefined, noneReason: null };
  }
  return checkedLenses(write, input.planId === undefined ? task.planId : input.planId, {
    lenses: input.verifyLenses,
    noneReason: input.verifyNoneReason,
  });
};

// A creation history line: the opening note, if any, and the reason nothing needs review, if any.
export const creationNote = (opening: string | null, noneReason: string | null): string | null =>
  [opening, noneReason === null ? null : noVerifyNote(noneReason)]
    .filter((line) => line !== null)
    .join('\n') || null;

// After an edit set lenses: records a "none" decision in the history, and starts the round of a card
// waiting in needsReview.
export const afterLensesSet = async (
  write: Write,
  task: Task,
  actor: Actor,
  decided: Decided,
): Promise<void> => {
  if (decided.lenses === undefined) return;
  if (decided.noneReason !== null) {
    await TaskEvent.create(
      {
        taskId: task.id,
        userId: write.userId,
        fromStatus: task.status,
        toStatus: task.status,
        actorKind: actor.kind,
        actorAgentId: actor.kind === 'agent' ? actor.agentId : null,
        actorSessionId: actor.kind === 'agent' ? actor.sessionId : null,
        note: noVerifyNote(decided.noneReason),
      },
      { transaction: write.transaction },
    );
  }
  await startRoundForStuckCard(write, task, actor);
};

// The history line of a card's decision that nothing on it needs review.
export const noVerifyNote = (reason: string): string => `No verification: ${reason}`;

/*
 * Lenses were just set on a card that is in needsReview: when no verifier of its latest round is
 * still without an answer, starts a round for them (the launch goes out after the commit), with the
 * claims kept on the card and the branch of the session that finished it. The agent that set the
 * lenses leads the round; an owner's edit leaves it to the finisher's lead, and with none the
 * launches end without a verdict and the card goes to its leader. A card in any other
 * status starts nothing: its finish starts the round.
 */
export const startRoundForStuckCard = async (
  write: Write,
  task: Task,
  actor: Actor,
): Promise<void> => {
  if (task.status !== 'needsReview' || task.verifyLenses.length === 0) return;
  const running = await TaskVerification.count({
    where: { userId: write.userId, taskId: task.id, verdict: null },
    transaction: write.transaction,
  });
  if (running > 0) return;
  const verifiers = (await allowedVerifiers(write.userId, task.planId, write.transaction)).filter(
    (verifier) => task.verifyLenses.includes(verifier.lens),
  );
  if (verifiers.length === 0) return;
  const finish = await TaskEvent.findOne({
    attributes: ['actorSessionId'],
    where: { userId: write.userId, taskId: task.id, toStatus: 'needsReview' },
    order: [['id', 'DESC']],
    transaction: write.transaction,
  });
  await startRound(write, task, {
    verifiers,
    claims: task.claims ?? [],
    workerSessionId: finish?.actorSessionId ?? null,
    leadSessionId: actor.kind === 'agent' ? actor.sessionId : undefined,
  });
  await TaskEvent.create(
    {
      taskId: task.id,
      userId: write.userId,
      fromStatus: 'needsReview',
      toStatus: 'needsReview',
      actorKind: actor.kind,
      actorAgentId: actor.kind === 'agent' ? actor.agentId : null,
      actorSessionId: actor.kind === 'agent' ? actor.sessionId : null,
      note: `Verifiers are checking it: ${verifiers.map((verifier) => `${verifier.name} (${verifier.lens})`).join(', ')}. Lenses were set on a card waiting in needsReview with no round running.`,
    },
    { transaction: write.transaction },
  );
};
