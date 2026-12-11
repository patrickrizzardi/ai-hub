import Project from '../../database/models/Project';
import { readReadinessFacts } from '../doorVerdict/gather';
import { readinessOf } from '../doorVerdict/readiness';

export const notReadyNote = async (
  userId: number,
  project: { id: number; slug: string },
  opened: { token: string; baseRef: string; headSha: string },
): Promise<string> => {
  const { token, baseRef, headSha } = opened;
  try {
    const row = await Project.findOne({
      where: { id: project.id, userId },
      attributes: ['gitApprovals'],
    });
    if (row === null || row.gitApprovals.merge !== 'gated') return '';
    const { missing } = readinessOf({
      ...(await readReadinessFacts({ userId, project, token, baseRef, sha: headSha })),
      baseRef,
    });
    if (missing.length === 0) return '';
    return `This project is not ready for auto-merge, missing: ${missing.join('; ')}. This pull request will not auto-merge: it waits, with nothing asked of the owner, until the project is ready.`;
  } catch (error) {
    console.error(`Judging the readiness of project ${project.id} for pr_create failed`, error);
    return '';
  }
};
