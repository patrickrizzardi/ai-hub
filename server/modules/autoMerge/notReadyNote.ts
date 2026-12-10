import Project from '../../database/models/Project';
import { readReadinessFacts } from '../doorVerdict/gather';
import { readinessOf } from '../doorVerdict/readiness';
import { fileReadinessCard } from '../doorVerdict/readinessCard';

/*
 * What pr_create adds to its answer when the project is not ready for auto-merge
 * (doorVerdict/readiness.ts): that it is not, what is missing, and that the pull request will not
 * auto-merge, so its merge waits for the owner. The owner's one readiness card is filed here too,
 * so the first pull request of a project says so before any verdict is computed. Empty text for a
 * ready project, one whose merge switch is not 'gated', and one whose readiness could not be read
 * now; never thrown, because the pull request is opened whatever this finds.
 */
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
    await fileReadinessCard(userId, project.id, missing);
    return `This project is not ready for auto-merge, missing: ${missing.join('; ')}. This pull request will not auto-merge: its merge waits for the owner until the project is ready, and the owner has one card about it.`;
  } catch (error) {
    console.error(`Judging the readiness of project ${project.id} for pr_create failed`, error);
    return '';
  }
};
