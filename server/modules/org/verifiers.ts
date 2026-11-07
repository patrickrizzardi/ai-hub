import { QueryTypes } from 'sequelize';
import type { Transaction } from 'sequelize';
import * as v from 'valibot';
import Agent from '../../database/models/Agent';
import OrgSettings from '../../database/models/OrgSettings';
import { sequelize } from '../../database/models';
import { OrgVerifiersPutSchema } from '../../../shared/validation/Org';
import type { OrgVerifiersView } from '../../../shared/validation/Org';
import { LibraryError } from '../library/errors';

/*
 * The org's allowed verifier agents (shared/validation/Org.ts OrgVerifiersPutSchema), stored in the
 * user's orgSettings row (migration 82), which the first PUT creates. No row reads as an empty list.
 * board/verify.ts reads it for a card whose plan has no list of its own. Over HTTP only: a PUT
 * answers with the full setting, and nothing changes it behind a client's back.
 *
 * An agent's delete takes its id off this list in its own transaction (dropOrgVerifier). A row
 * written before that held the ids of agents deleted since; the view leaves out every id that is not
 * one of the user's agents now, so a client can send the list it was given back unchanged.
 */

// The ids of `ids` that are the user's agents now, in the order given.
export const ownAgentIds = async (
  userId: number,
  ids: ReadonlyArray<number>,
  transaction?: Transaction,
): Promise<Array<number>> => {
  if (ids.length === 0) return [];
  const found = await Agent.findAll({
    attributes: ['id'],
    where: { userId, id: [...ids] },
    ...(transaction === undefined ? {} : { transaction }),
  });
  const own = new Set(found.map((agent) => agent.id));
  return ids.filter((id) => own.has(id));
};

const viewOf = async (row: OrgSettings | null): Promise<OrgVerifiersView> => ({
  verifierAgentIds: row === null ? [] : await ownAgentIds(row.userId, row.verifierAgentIds),
  updatedAt: row === null ? null : row.updatedAt.toISOString(),
});

export const findOrgVerifiers = async (userId: number): Promise<OrgVerifiersView> =>
  viewOf(await OrgSettings.findByPk(userId));

// The whole list, replacing the stored one; an id that is not one of the user's agents is 404.
export const putOrgVerifiers = async (
  userId: number,
  input: unknown,
): Promise<OrgVerifiersView> => {
  const { verifierAgentIds } = v.parse(OrgVerifiersPutSchema, input);
  if (verifierAgentIds.length > 0) {
    const found = await Agent.count({ where: { userId, id: verifierAgentIds } });
    if (found !== verifierAgentIds.length) throw new LibraryError('No such agent', 'notFound');
  }
  const [row] = await OrgSettings.upsert({ userId, verifierAgentIds }, { returning: true });
  return viewOf(row);
};

// Takes a deleted agent's id off the user's org list, inside the delete's transaction.
export const dropOrgVerifier = async (
  userId: number,
  agentId: number,
  transaction: Transaction,
): Promise<void> => {
  await sequelize.query(
    `UPDATE "orgSettings"
        SET "verifierAgentIds" = array_remove("verifierAgentIds", CAST(:agentId AS BIGINT)),
            "updatedAt" = now()
      WHERE "userId" = :userId AND CAST(:agentId AS BIGINT) = ANY("verifierAgentIds")`,
    { replacements: { userId, agentId }, type: QueryTypes.UPDATE, transaction },
  );
};
