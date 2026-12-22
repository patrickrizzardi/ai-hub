import { QueryTypes } from 'sequelize';
import * as v from 'valibot';
import { sequelize } from '../../../database/models';
import {
  PressBodySchema,
  WALKTHROUGH_RETIRED_MESSAGE,
} from '../../../../shared/validation/Walkthrough';
import type {
  PressBody,
  StuckOn,
  WalkthroughView,
} from '../../../../shared/validation/Walkthrough';
import { handedOver, shownMessage } from '../ownerInput';
import { messageRecorded } from '../queuedDelivery';
import { ownedSession } from '../sessions';
import { WalkthroughError } from './errors';
import { recordPressMessage } from './pressMessages';
import { markStuck, pressStep } from './rules';
import {
  PRESS_COLUMNS,
  listWalkthroughs,
  pressRows,
  pressesOf,
  publishWalkthrough,
  readWalkthrough,
  rulesStateOf,
  saveRulesState,
  walkthroughViewOf,
} from './store';
import type { PressRow, WalkthroughRow } from './store';
import { pressText, stuckText } from './wording';

const noSuchWalkthrough = (): WalkthroughError =>
  new WalkthroughError('No such walkthrough', 'notFound');

const ownedWalkthrough = async (userId: number, id: string): Promise<WalkthroughRow> => {
  const row = await readWalkthrough(userId, id);
  if (row === null) throw noSuchWalkthrough();
  return row;
};

const refuseRetired = async (userId: number, row: WalkthroughRow): Promise<void> => {
  const session = await ownedSession(userId, row.liveSessionId);
  if (session.retired) {
    throw new WalkthroughError(WALKTHROUGH_RETIRED_MESSAGE, 'conflict', 'sessionRetired');
  }
};

const viewOf = async (userId: number, id: string): Promise<WalkthroughView> => {
  const row = await ownedWalkthrough(userId, id);
  return walkthroughViewOf(row, await pressesOf(id));
};

export const listSessionWalkthroughs = async (
  userId: number,
  sessionId: string,
): Promise<Array<WalkthroughView>> => {
  await ownedSession(userId, sessionId);
  return listWalkthroughs(userId, sessionId);
};

const markFailed = async (pressId: string, failure: string): Promise<void> => {
  await pressRows(
    `UPDATE "walkthroughPresses" SET "state" = 'failed', "failure" = $2
      WHERE "id" = $1 AND "state" = 'queued' RETURNING ${PRESS_COLUMNS}`,
    [pressId, failure],
  );
};

const sendPress = async (userId: number, walkthroughId: string, press: PressRow): Promise<void> => {
  try {
    const messageId = await handedOver({
      userId,
      sessionId: press.sessionId,
      text: press.text,
      onMessage: (id) => recordPressMessage(press.id, id),
    });
    if (messageId !== null) await messageRecorded(messageId);
  } catch (error) {
    const shown = shownMessage(error);
    if (shown === null) console.error('Handing a walkthrough press to the agent failed', error);
    await markFailed(press.id, shown ?? 'Something went wrong');
  }
  await publishWalkthrough(userId, walkthroughId);
};

export const pressWalkthrough = async (
  userId: number,
  walkthroughId: string,
  input: unknown,
): Promise<WalkthroughView> => {
  const body: PressBody = v.parse(PressBodySchema, input);
  const existing = await ownedWalkthrough(userId, walkthroughId);
  await refuseRetired(userId, existing);
  const pressed = await sequelize.transaction(async (transaction) => {
    const locked = await readWalkthrough(userId, walkthroughId, { transaction, forUpdate: true });
    if (locked === null) throw noSuchWalkthrough();
    const before = rulesStateOf(locked);
    const outcome = pressStep(before, body, new Date().toISOString());
    if (!outcome.ok) throw new WalkthroughError(outcome.reason, 'conflict', 'notCurrent');
    await saveRulesState(walkthroughId, outcome.walkthrough, transaction);
    const text = pressText(before, outcome.walkthrough, outcome.press);
    const [press] = await pressRows(
      `INSERT INTO "walkthroughPresses"
         ("id", "walkthroughId", "sessionId", "stepKey", "kind", "answer", "text")
       VALUES (gen_random_uuid(), $1, $2, $3, $4, $5::jsonb, $6)
       RETURNING ${PRESS_COLUMNS}`,
      [
        walkthroughId,
        locked.liveSessionId,
        body.stepKey,
        body.kind,
        outcome.press.answer === null ? null : JSON.stringify(outcome.press.answer),
        text,
      ],
      { transaction },
    );
    if (press === undefined) throw new Error('The press insert returned no row');
    return press;
  });
  await publishWalkthrough(userId, walkthroughId);
  await sendPress(userId, walkthroughId, pressed);
  return viewOf(userId, walkthroughId);
};

export const retryPress = async (userId: number, pressId: string): Promise<WalkthroughView> => {
  const [owned] = await pressRows(
    `SELECT ${PRESS_COLUMNS} FROM "walkthroughPresses" WHERE "id" = $1`,
    [pressId],
  );
  if (owned === undefined) throw noSuchWalkthrough();
  const walkthrough = await ownedWalkthrough(userId, owned.walkthroughId);
  await refuseRetired(userId, walkthrough);
  const [queued] = await sequelize.query<PressRow>(
    `UPDATE "walkthroughPresses" SET "state" = 'queued', "failure" = NULL, "messageId" = NULL,
            "sessionId" = $2
      WHERE "id" = $1 AND "state" = 'failed' RETURNING ${PRESS_COLUMNS}`,
    { bind: [pressId, walkthrough.liveSessionId], type: QueryTypes.SELECT },
  );
  if (queued === undefined) {
    throw new WalkthroughError(
      'This press was not marked as not delivered, so it is not sent again',
      'conflict',
    );
  }
  await publishWalkthrough(userId, walkthrough.id);
  await sendPress(userId, walkthrough.id, queued);
  return viewOf(userId, walkthrough.id);
};

export interface StuckWording {
  text: string;
  commit: () => Promise<void>;
}

export const stuckWording = async (
  userId: number,
  sessionId: string,
  stuckOn: StuckOn,
  words: string,
): Promise<StuckWording> => {
  const row = await ownedWalkthrough(userId, stuckOn.walkthroughId);
  await refuseRetired(userId, row);
  if (row.liveSessionId !== sessionId) {
    throw new WalkthroughError(
      'This walkthrough is not live in this session',
      'conflict',
      'notCurrent',
    );
  }
  const state = rulesStateOf(row);
  const marked = markStuck(state, { key: stuckOn.stepKey, text: words }, new Date().toISOString());
  const step = state.steps.find((candidate) => candidate.key === stuckOn.stepKey);
  if (!marked.ok || step === undefined) {
    throw new WalkthroughError(
      marked.ok ? `There is no step ${stuckOn.stepKey}` : marked.reason,
      'conflict',
      'notCurrent',
    );
  }
  return {
    text: stuckText(state, step, words),
    commit: async () => {
      await sequelize.transaction(async (transaction) => {
        const locked = await readWalkthrough(userId, row.id, { transaction, forUpdate: true });
        if (locked === null) return;
        const again = markStuck(
          rulesStateOf(locked),
          { key: stuckOn.stepKey, text: words },
          new Date().toISOString(),
        );
        if (again.ok) await saveRulesState(row.id, again.walkthrough, transaction);
      });
      await publishWalkthrough(userId, row.id);
    },
  };
};
