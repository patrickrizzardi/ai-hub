import type { Transaction } from 'sequelize';
import * as v from 'valibot';
import Agent from '../../database/models/Agent';
import { SshAccessChangeFieldsSchema } from '../../../shared/validation/LibraryChange';
import type { SshAccessLevel } from '../../../shared/validation/SshAccess';
import type {
  SshAccessChangeFields,
  SshAccessStanding,
} from '../../../shared/validation/LibraryChange';
import { LevelSchema, SshAccessPutSchema } from '../../../shared/validation/SshAccess';
import { LibraryError } from '../library/errors';
import { pushLayer, standingOf, writeLayerIn } from './sshAccess';
import { requestRefusalText, requestStanding } from './sshRequestAvailability';

/*
 * What the library change pipeline (library/changeKinds.ts, kind sshAccess) needs of an agent's
 * request for SSH access: how the request is read and checked, why an approval is refused, and what
 * approving does. The request is only ever a create (migration 106's libraryChanges_sshAccess_
 * create_only): nothing exists until the owner approves, which writes the agent's SSH access layer
 * (sshAccess.ts) in the approval's own transaction, so the layer and the request's status never
 * disagree. The request names the agent that asks (the proposer: the hub sets it from the run, an
 * agent never names another), the hours it asks for and the level (observe or admin).
 */

// "SSH access for 4 hours" for admin, "SSH observe access for 4 hours" for observe
const requestLabel = (hours: number | null, level: SshAccessLevel): string => {
  const access = level === 'admin' ? 'SSH access' : `SSH ${level} access`;
  if (hours === null) return `${access} with no time limit`;
  return `${access} for ${hours} ${hours === 1 ? 'hour' : 'hours'}`;
};

const refuse = (message: string): LibraryError => new LibraryError(message, 'conflict');

export const sshRequestSpec = {
  /*
   * The whole request from what the tool gave (the asking agent's id and the hours): its name, the
   * agent's name and its standing access now. `hours` is judged as the Tools tab's timer is
   * (SshAccessPutSchema), so a value out of range names the field.
   */
  merge: async (
    given: Record<string, unknown>,
    userId: number,
    transaction: Transaction,
  ): Promise<SshAccessChangeFields> => {
    const { hours } = v.parse(SshAccessPutSchema, { hours: given['hours'] });
    const level = v.parse(LevelSchema, given['level']);
    const agentId = v.parse(v.pipe(v.number(), v.integer(), v.minValue(1)), given['agentId']);
    const agent = await Agent.findOne({ where: { id: agentId, userId }, transaction });
    if (agent === null) throw new LibraryError('Your agent no longer exists', 'notFound');
    return {
      name: requestLabel(hours, level),
      agentId,
      agentName: agent.name,
      hours,
      level,
      atRequest: await standingOf(userId, agentId, transaction),
      chatUntil: v.parse(v.nullable(v.pipe(v.string(), v.isoTimestamp())), given['chatUntil']),
    };
  },

  validate: (operation: string, input: unknown): SshAccessChangeFields => {
    if (operation !== 'create') {
      throw refuse('An SSH access request is only ever asked for, never changed.');
    }
    return v.parse(SshAccessChangeFieldsSchema, input);
  },

  /*
   * Why approving, or restoring, the request is refused now, or null: the agent is gone, may not ask
   * (the owner switched it off), SSH is switched off for the user, or the user has no server.
   */
  refusal: async (userId: number, fields: SshAccessChangeFields): Promise<string | null> =>
    requestRefusalText(await requestStanding(userId, fields.agentId)),

  // Whether the request starts in the chat of the asking session, not the Inbox.
  startsInChat: (fields: SshAccessChangeFields): boolean => fields.chatUntil !== null,

  // The agent's standing access now: the detail's `current` while the request waits.
  standing: async (userId: number, fields: SshAccessChangeFields): Promise<SshAccessStanding> =>
    standingOf(userId, fields.agentId),

  /*
   * Approves: re-checks (refusal), then writes the agent's layer for the hours the request shows,
   * replacing a live layer and keeping the base, and answers the layer's id. A refusal stays
   * pending (changes.ts).
   */
  apply: async (
    userId: number,
    fields: SshAccessChangeFields,
    transaction: Transaction,
  ): Promise<number> => {
    const refusal = await sshRequestSpec.refusal(userId, fields);
    if (refusal !== null) throw refuse(refusal);
    return writeLayerIn(
      userId,
      fields.agentId,
      { hours: fields.hours, level: fields.level },
      transaction,
    );
  },

  // After the commit: the layer, and the one it ended, to the user's open clients.
  push: pushLayer,
};
