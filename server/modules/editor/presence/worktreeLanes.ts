import { Op } from 'sequelize';
import Worktree from '../../../database/models/Worktree';
import type { LaneSubject } from '../../../../shared/utils/lanes';
import { agentNamesOf } from '../../liveWork/liveWork';
import type { PlaceRoot } from '../access';

/*
 * Who each worktree of a project belongs to, in the form the client's lanes are made from
 * (shared/utils/lanes.ts): the owner's own, or an agent by the name of the session's agent. The
 * agent's name is read the way the live work module reads it, so a lane here is the lane the client
 * draws. Two queries, whatever the number of worktrees.
 */
export const worktreeLaneSubjects = async (
  projectId: number,
  known: ReadonlyArray<PlaceRoot>,
): Promise<Array<LaneSubject>> => {
  const rows = await Worktree.findAll({
    where: { projectId, id: { [Op.in]: known.map((root) => root.worktreeId) } },
    attributes: ['id', 'sessionId'],
  });
  const names = await agentNamesOf(
    rows.flatMap((row) => (row.sessionId === null ? [] : [row.sessionId])),
  );
  const sessionOf = new Map(rows.map((row) => [row.id, row.sessionId]));
  return known.map((root) => {
    const sessionId = sessionOf.get(root.worktreeId) ?? null;
    return {
      id: root.worktreeId,
      mine: root.ownerWorktree,
      who: sessionId === null ? null : (names.get(sessionId) ?? null),
    };
  });
};
