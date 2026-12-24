import { asBackground, GithubError, githubApi } from '../github';
import { setWebhookVerified } from '../githubEvents';
import { readPublicOrigin } from '../proofComment';
import { ensureWebhookSecret } from '../secrets';
import type { GitProject } from '../worktrees';

const WEBHOOK_PATH = '/api/v1/webhooks/github';
const WEBHOOK_EVENTS = [
  'check_suite',
  'check_run',
  'workflow_run',
  'status',
  'pull_request',
  'push',
] as const;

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

const hookWritten = async (
  project: GitProject,
  token: string,
  existing: Hook | undefined,
  url: string,
): Promise<Hook> => {
  const { slug } = project;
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
    return githubApi.request<Hook>(token, 'POST', `/repos/${slug}/hooks`, { name: 'web', ...body });
  }
  return githubApi.request<Hook>(token, 'PATCH', `/repos/${slug}/hooks/${existing.id}`, body);
};

// Registers or updates the hook, reads it back from GitHub, and answers whether what GitHub stores is
// active, JSON and subscribed to every event the hub needs.
const registerOnGithub = async (
  project: GitProject,
  token: string,
  url: string,
): Promise<boolean> => {
  const { slug } = project;
  const hooks = await githubApi.list<Hook>(token, `/repos/${slug}/hooks?per_page=100`);
  const existing = hooks.items.find((hook) => hook.config?.url === url);
  if (existing !== undefined && hookIsCurrent(existing)) return true;
  const written = await hookWritten(project, token, existing, url);
  return hookIsCurrent(await githubApi.request<Hook>(token, 'GET', `/repos/${slug}/hooks/${written.id}`));
};

const keepOnce = async (project: GitProject, token: string): Promise<void> => {
  const origin = readPublicOrigin();
  if (!origin.ok) return;
  const url = `${origin.origin}${WEBHOOK_PATH}`;
  const key = `${project.id}:${url}`;
  const checkedAt = lastCheckedAt.get(key);
  if (checkedAt !== undefined && Date.now() - checkedAt < RECHECK_AFTER_MS) return;
  try {
    const verified = await asBackground('webhookRegistration', async () =>
      registerOnGithub(project, token, url),
    );
    setWebhookVerified(project.id, verified);
    if (!verified) {
      noteProblem(
        project.id,
        `GitHub did not keep the hub's webhook on ${project.slug} as written (it must be active, JSON, and subscribed to ${WEBHOOK_EVENTS.join(', ')}); the hub keeps polling that repository`,
      );
      return;
    }
    lastCheckedAt.set(key, Date.now());
    noteProblem(project.id, null);
  } catch (error) {
    setWebhookVerified(project.id, false);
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
  const held = running.get(project.id);
  if (held !== undefined) return held;
  const entry = keepOnce(project, token).finally(() => running.delete(project.id));
  running.set(project.id, entry);
  return entry;
};
