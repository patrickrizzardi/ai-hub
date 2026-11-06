import * as v from 'valibot';
import Agent from '../../database/models/Agent';
import OrgSettings from '../../database/models/OrgSettings';
import { OrgVerifiersPutSchema } from '../../../shared/validation/Org';
import type { OrgVerifiersView } from '../../../shared/validation/Org';
import { LibraryError } from '../library/errors';

/*
 * The org's allowed verifier agents (shared/validation/Org.ts OrgVerifiersPutSchema), stored in the
 * user's orgSettings row (migration 82), which the first PUT creates. No row reads as an empty list.
 * board/verify.ts reads it for a card whose plan has no list of its own. Over HTTP only: a PUT
 * answers with the full setting, and nothing changes it behind a client's back.
 */

const viewOf = (row: OrgSettings | null): OrgVerifiersView => ({
  verifierAgentIds: row?.verifierAgentIds ?? [],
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
