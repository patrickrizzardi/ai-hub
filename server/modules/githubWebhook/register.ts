import { asBackground, GithubError, githubApi } from '../github';
import { readPublicOrigin } from '../proofComment';
import { ensureWebhookSecret } from '../secrets';
import type { GitProject } from '../worktrees';

const WEBHOOK_PATH = '/api/v1/webhooks/github';
const WEBHOOK_EVENTS = ['check_suite', 'check_run', 'workflow_run', 'pull_request'] as const;

const RECHECK_AFTER_MS = 60 * 60_000;

interface Hook {
  id: number;
  active?: boolean;
  events?: Array<string>;
  config?: { url?: string; content_type?: string };
}

const lastProblems = new Map<number, string>();
const lastCheckedAt = new Map<string, number>();
const running = new Map<number, Promise<void>>();

const noteProblem = (projectId: number, problem: string | null): void => {
  if (problem === null) lastProblems.delete(projectId);
  else if (lastProblems.get(projectId) !== problem) {
    lastProblems.set(projectId, problem);
    console.warn(problem);
  }
};

const missingScopeProblem = (slug: string, error: GithubError): string =>
  `The hub could not register its webhook on ${slug}: the GitHub token cannot manage webhooks there. It needs the admin:repo_hook scope (a fine-grained token needs the Webhooks repository permission with read and write access, and admin rights on the repository). GitHub said: ${error.message}`;

const hookIsCurrent = (hook: Hook): boolean =>
  hook.active === true &&
  hook.config?.content_type === 'json' &&
  WEBHOOK_EVENTS.every((event) => hook.events?.includes(event) === true);

const registerOnGithub = async (project: GitProject, token: string, url: string): Promise<void> => {
  const { slug } = project;
  const hooks = await githubApi.list<Hook>(token, `/repos/${slug}/hooks?per_page=100`);
  const existing = hooks.items.find((hook) => hook.config?.url === url);
  if (existing !== undefined && hookIsCurrent(existing)) return;
  const body = {
    active: true,
    events: [...WEBHOOK_EVENTS],
    config: {
      url,
      content_type: 'json',
      secret: await ensureWebhookSecret(project.userId),
      insecure_ssl: '0',
    },
  };
  if (existing === undefined) {
    await githubApi.request(token, 'POST', `/repos/${slug}/hooks`, { name: 'web', ...body });
  } else {
    await githubApi.request(token, 'PATCH', `/repos/${slug}/hooks/${existing.id}`, body);
  }
};

const keepOnce = async (project: GitProject, token: string): Promise<void> => {
  const origin = readPublicOrigin();
  if (!origin.ok) return;
  const url = `${origin.origin}${WEBHOOK_PATH}`;
  const key = `${project.id}:${url}`;
  const checkedAt = lastCheckedAt.get(key);
  if (checkedAt !== undefined && Date.now() - checkedAt < RECHECK_AFTER_MS) return;
  try {
    await asBackground('webhookRegistration', async () => registerOnGithub(project, token, url));
    lastCheckedAt.set(key, Date.now());
    noteProblem(project.id, null);
  } catch (error) {
    if (!(error instanceof GithubError)) {
      noteProblem(
        project.id,
        `The hub could not register its webhook on ${project.slug}: ${error instanceof Error ? error.message : String(error)}`,
      );
      return;
    }
    if (error.kind === 'rateLimited' || error.kind === 'auth') throw error;
    noteProblem(
      project.id,
      error.kind === 'permission' || error.kind === 'notFound'
        ? missingScopeProblem(project.slug, error)
        : `The hub could not register its webhook on ${project.slug}: ${error.message}`,
    );
  }
};

export const keepWebhookRegistered = async (project: GitProject, token: string): Promise<void> => {
  const { merge } = project.gitApprovals;
  if (merge !== 'gated' && merge !== 'never') return;
  const held = running.get(project.id);
  if (held !== undefined) return held;
  const entry = keepOnce(project, token).finally(() => running.delete(project.id));
  running.set(project.id, entry);
  return entry;
};
