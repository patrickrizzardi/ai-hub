import type { Transaction } from 'sequelize';
import * as v from 'valibot';
import Agent from '../../database/models/Agent';
import { SshAccessChangeFieldsSchema } from '../../../shared/validation/LibraryChange';
import type { SshAccessLevel, SshUntil } from '../../../shared/validation/SshAccess';
import type {
  SshAccessChangeFields,
  SshAccessStanding,
} from '../../../shared/validation/LibraryChange';
import { hoursOfUntil, LevelSchema, SshUntilSchema } from '../../../shared/validation/SshAccess';
import { LibraryError } from '../library/errors';
import { HostAccessError } from './errors';
import { pushLayer, standingOf, writeLayerIn } from './sshAccess';
import { requestRefusalText, requestStanding } from './sshRequestAvailability';
import { findUntilTarget } from './sshUntilTarget';
import type { UntilTarget } from './sshUntilTarget';
import { findOwned } from '../findOwned';

/*
 * What the library change pipeline (library/changeKinds.ts, kind sshAccess) needs of an agent's
 * request for SSH access: how the request is read and checked, why an approval is refused, and what
 * approving does. The request is only ever a create (migration 106's libraryChanges_sshAccess_
 * create_only): nothing exists until the owner approves, which writes the agent's SSH access layer
 * (sshAccess.ts) in the approval's own transaction, so the layer and the request's status never
 * disagree. The request names the agent that asks (the proposer: the hub sets it from the run, an
 * agent never names another), how long it asks for (`until`: hours, no limit, or until one board card
 * or plan is done or cancelled) and the level (observe or admin). A card or plan must be the user's
 * own and still open when the request is made and again when it is approved or restored; the
 * request's name carries its number and title.
 */

// "SSH access for 4 hours" for admin, "SSH observe access for 4 hours" for observe,
// "SSH access until card #12 "Fix login" is done or cancelled"
const requestLabel = (
  until: SshUntil,
  level: SshAccessLevel,
  target: UntilTarget | null,
): string => {
  const access = level === 'admin' ? 'SSH access' : `SSH ${level} access`;
  if (target !== null) {
    return `${access} until ${target.label} "${target.title}" is done or cancelled`;
  }
  if (until.kind === 'hours') {
    return `${access} for ${until.hours} ${until.hours === 1 ? 'hour' : 'hours'}`;
  }
  return `${access} with no time limit`;
};

// What the layer lasts: what the owner changed it to on approval, else what the agent asked for.
const grantedUntilOf = (fields: SshAccessChangeFields): SshUntil =>
  fields.grantedUntil ?? fields.until;

const refuse = (message: string): LibraryError => new LibraryError(message, 'conflict');

// A card or plan the request names, as the library's refusals say it: another user's or a missing one is
// 'notFound', a finished one 'conflict'. Locks the row when a transaction is given.
const targetOf = async (
  userId: number,
  until: SshUntil,
  transaction?: Transaction,
): Promise<UntilTarget | null> => {
  try {
    return await findUntilTarget(userId, until, transaction);
  } catch (error) {
    if (error instanceof HostAccessError && error.kind !== 'invalid' && error.kind !== 'failed') {
      throw new LibraryError(error.message, error.kind);
    }
    throw error;
  }
};

export const sshRequestSpec = {
  /*
   * The whole request from what the tool gave (the asking agent's id and `until`): its name, the
   * agent's name and its standing access now. `until` is judged as the Tools tab's timer is
   * (SshUntilSchema), so a value out of range names the field, and a card or plan is checked
   * (targetOf).
   */
  merge: async (
    given: Record<string, unknown>,
    userId: number,
    transaction: Transaction,
  ): Promise<SshAccessChangeFields> => {
    const until = v.parse(SshUntilSchema, given['until']);
    const level = v.parse(LevelSchema, given['level']);
    const agentId = v.parse(v.pipe(v.number(), v.integer(), v.minValue(1)), given['agentId']);
    const agent = await findOwned(
      Agent,
      { id: agentId, userId, transaction },
      () => new LibraryError('Your agent no longer exists', 'notFound'),
    );
    return {
      name: requestLabel(until, level, await targetOf(userId, until, transaction)),
      agentId,
      agentName: agent.name,
      until,
      hours: hoursOfUntil(until),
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
   * (the owner switched it off), SSH is switched off for the user, the user has no server, or the card
   * or plan it asks until is gone or finished. The owner may approve it for another `until` (withGranted),
   * which is what the layer then gets and what the card or plan check is made on.
   */
  refusal: async (userId: number, fields: SshAccessChangeFields): Promise<string | null> => {
    const standing = requestRefusalText(await requestStanding(userId, fields.agentId));
    if (standing !== null) return standing;
    try {
      await findUntilTarget(userId, grantedUntilOf(fields));
      return null;
    } catch (error) {
      if (error instanceof HostAccessError && error.kind !== 'failed') return `${error.message}.`;
      throw error;
    }
  },

  // Whether the request starts in the chat of the asking session, not the Inbox.
  startsInChat: (fields: SshAccessChangeFields): boolean => fields.chatUntil !== null,

  // The agent's standing access now: the detail's `current` while the request waits.
  standing: async (userId: number, fields: SshAccessChangeFields): Promise<SshAccessStanding> =>
    standingOf(userId, fields.agentId),

  /*
   * Approves: re-checks (refusal), then writes the agent's layer for the `until` the request shows,
   * replacing a live layer and keeping the base, and answers the layer's id. A card or plan is
   * checked again inside the transaction, with its row locked (a move to done that races the
   * approval ends the layer, it never slips past). A refusal stays pending (changes.ts).
   */
  apply: async (
    userId: number,
    fields: SshAccessChangeFields,
    transaction: Transaction,
  ): Promise<number> => {
    const refusal = await sshRequestSpec.refusal(userId, fields);
    if (refusal !== null) throw refuse(refusal);
    await targetOf(userId, grantedUntilOf(fields), transaction);
    return writeLayerIn(
      userId,
      fields.agentId,
      { until: grantedUntilOf(fields), level: fields.level },
      transaction,
    );
  },

  /*
   * The request as the owner approves it for `until` (the approval's own, LibraryChange.ts
   * LibraryChangeApproveSchema): the same request with `grantedUntil` set, or the request itself when
   * `until` is what was asked. The card or plan it names is checked as a request's is, so another
   * user's, or a missing one, is 'notFound' and a finished one 'conflict', before anything else about
   * the approval is judged. A card or plan is locked (FOR SHARE) in the approval's transaction.
   */
  withGranted: async (
    userId: number,
    fields: SshAccessChangeFields,
    until: SshUntil,
    transaction: Transaction,
  ): Promise<SshAccessChangeFields> => {
    await targetOf(userId, until, transaction);
    if (Bun.deepEquals(until, fields.until)) return fields;
    return { ...fields, grantedUntil: until };
  },

  // After the commit: the layer, and the one it ended, to the user's open clients.
  push: pushLayer,
};
