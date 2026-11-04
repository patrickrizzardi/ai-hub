import Project from '../../database/models/Project';
import { GithubUrlSchema } from '../../../shared/validation/Project';
import * as v from 'valibot';
import { SecretsError } from '../secrets/errors';
import { readSecret } from '../secrets/store';
import { WorktreeError } from './errors';

/*
 * The project a git tool acts on, and the token it acts with. The repository is always the project's
 * own: its stored githubUrl, read again on every call and taken apart into owner and repo here; no
 * address or repository name ever comes from the agent. The token is the user's one GitHub token in
 * the secrets store (readSecret stamps its lastUsedAt), read for each call that reaches GitHub.
 */

export interface GitProject {
  id: number;
  userId: number;
  name: string;
  // owner/repo, as https://github.com/<slug> names it
  slug: string;
  owner: string;
  gitApproval: Project['gitApproval'];
}

export const gitProjectOf = async (
  userId: number,
  projectId: number | null,
): Promise<GitProject> => {
  if (projectId === null) {
    throw new WorktreeError(
      'This session is in no project, so it has no GitHub repository to work with. Move to a project cloned from GitHub first (change_project).',
    );
  }
  const project = await Project.findOne({ where: { id: projectId, userId } });
  if (project === null) throw new WorktreeError("This session's project no longer exists.");
  if (project.githubUrl === null) {
    throw new WorktreeError(
      `The project ${project.name} was not cloned from GitHub, so it has no repository for the git tools. They work only in a project made from a GitHub address.`,
    );
  }
  // the stored address is already canonical; parsing it again is what keeps anything else out
  const canonical = v.safeParse(GithubUrlSchema, project.githubUrl);
  if (!canonical.success) throw new Error(`Project ${project.id} has a malformed githubUrl`);
  const slug = canonical.output.replace(/^https:\/\/github\.com\//, '');
  const [owner = ''] = slug.split('/');
  return {
    id: project.id,
    userId,
    name: project.name,
    slug,
    owner,
    gitApproval: project.gitApproval,
  };
};

export const NO_GIT_TOKEN =
  'The owner has no GitHub token in Settings › Secrets, so the hub cannot reach GitHub for this. The owner has to add one.';

export const gitTokenOf = async (userId: number): Promise<string> => {
  try {
    return await readSecret(userId, { kind: 'git' });
  } catch (error) {
    if (error instanceof SecretsError && error.kind === 'notFound') {
      throw new WorktreeError(NO_GIT_TOKEN);
    }
    throw error;
  }
};
