import type { Transaction, WhereOptions } from 'sequelize';
import { Op } from 'sequelize';
import * as v from 'valibot';
import SecretEvent from '../../database/models/SecretEvent';
import type {
  SecretEventAttributes,
  SecretEventCreationAttributes,
} from '../../database/models/SecretEvent';
import { SecretEventQuerySchema } from '../../../shared/validation/Secret';
import type { SecretEventPage, SecretEventView } from '../../../shared/validation/Secret';

/*
 * The secrets change log: one row per change, written in the same transaction as the change, so a
 * change that rolls back leaves no line and a line never names a change that did not happen. A
 * line holds names and ids only (models/SecretEvent.ts); nothing that writes one has a value to
 * give it.
 */

export type EventInput = Omit<SecretEventCreationAttributes, 'userId'>;

export const recordEvents = async (
  transaction: Transaction,
  userId: number,
  events: ReadonlyArray<EventInput>,
): Promise<void> => {
  if (events.length === 0) return;
  await SecretEvent.bulkCreate(
    events.map((event) => ({ ...event, userId })),
    { transaction },
  );
};

const viewOf = (event: SecretEventAttributes): SecretEventView => ({
  id: event.id,
  secretId: event.secretId,
  kind: event.kind,
  action: event.action,
  name: event.name,
  previousName: event.previousName,
  envName: event.envName,
  projectId: event.projectId,
  at: event.at.toISOString(),
});

// A page of the caller's log, newest first (shared/validation/Secret.ts SecretEventQuerySchema).
export const listEvents = async (userId: number, query: unknown): Promise<SecretEventPage> => {
  const { projectId, kind, before, limit } = v.parse(SecretEventQuerySchema, query ?? {});
  const where: WhereOptions<SecretEventAttributes> = {
    userId,
    ...(projectId === undefined ? {} : { projectId }),
    ...(kind === undefined ? {} : { kind }),
    ...(before === undefined ? {} : { id: { [Op.lt]: before } }),
  };
  // one more than the page, to know whether an older page exists
  const rows = await SecretEvent.findAll({ where, order: [['id', 'DESC']], limit: limit + 1 });
  const page = rows.slice(0, limit);
  const last = page.at(-1);
  return {
    events: page.map((row) => viewOf(row.get({ plain: true }))),
    nextBefore: rows.length > limit && last !== undefined ? last.id : null,
  };
};
