import { Op } from 'sequelize';
import type { Transaction } from 'sequelize';
import ArtifactShare from '../../database/models/ArtifactShare';
import type { ArtifactSharing } from '../../../shared/validation/Artifact';

export interface SharingSummary {
  sharing: ArtifactSharing;
  sharedWith: number;
}

export const NOT_SHARED: SharingSummary = { sharing: 'none', sharedWith: 0 };

/*
 * How each artifact is shared right now (id -> summary), from its active shares only: not revoked
 * and not past their expiry. A public share wins over an email one; for email, `sharedWith` counts
 * the distinct people across the artifact's active email shares. One query for all of them.
 */
export const sharingOfArtifacts = async (
  artifactIds: ReadonlyArray<string>,
  transaction?: Transaction,
): Promise<Map<string, SharingSummary>> => {
  const summaries = new Map<string, SharingSummary>();
  if (artifactIds.length === 0) return summaries;
  const shares = await ArtifactShare.findAll({
    attributes: ['artifactId', 'access', 'emails'],
    where: {
      artifactId: { [Op.in]: [...artifactIds] },
      revokedAt: { [Op.is]: null },
      [Op.or]: [{ expiresAt: { [Op.is]: null } }, { expiresAt: { [Op.gt]: new Date() } }],
    },
    ...(transaction === undefined ? {} : { transaction }),
  });
  const people = new Map<string, Set<string>>();
  const publicIds = new Set<string>();
  for (const share of shares) {
    if (share.access === 'public') {
      publicIds.add(share.artifactId);
      continue;
    }
    const held = people.get(share.artifactId) ?? new Set<string>();
    for (const email of share.emails) held.add(email.toLowerCase());
    people.set(share.artifactId, held);
  }
  for (const id of artifactIds) {
    if (publicIds.has(id)) {
      summaries.set(id, { sharing: 'public', sharedWith: 0 });
      continue;
    }
    const held = people.get(id);
    if (held !== undefined) summaries.set(id, { sharing: 'email', sharedWith: held.size });
  }
  return summaries;
};
