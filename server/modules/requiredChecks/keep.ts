import { GithubError } from '../github/client';
import { asBackground } from '../github/callContext';
import { ensureRequiredChecks } from './ensure';
import { errorText } from '../../../shared/utils/errorText';

const lastProblems = new Map<number, string>();

const noteProblem = (projectId: number, problem: string): void => {
  if (lastProblems.get(projectId) === problem) return;
  lastProblems.set(projectId, problem);
  console.warn(`The hub could not turn on the required checks of project ${projectId}: ${problem}`);
};

const stopsUser = (error: unknown): boolean =>
  error instanceof GithubError && (error.kind === 'rateLimited' || error.kind === 'auth');

export const keepRequiredChecks = async (
  userId: number,
  project: { id: number; slug: string; gitApprovals: { merge: string } },
  token: string,
): Promise<void> => {
  if (project.gitApprovals.merge !== 'gated' && project.gitApprovals.merge !== 'never') return;
  try {
    const result = await asBackground('requiredChecks', async () =>
      ensureRequiredChecks(userId, project, token),
    );
    if (result.kind === 'unusableManifest') noteProblem(project.id, result.problem);
    if (result.kind !== 'tried') return;
    const { outcome, detail, checkNames } = result.attempt;
    console.log(
      `Required checks of project ${project.id} (${checkNames.join(', ')}): ${outcome}: ${detail}${outcome === 'refused' ? '. The hub gate still enforces them on every merge it does.' : ''}`,
    );
  } catch (error) {
    if (stopsUser(error)) throw error;
    noteProblem(project.id, errorText(error));
  }
};
