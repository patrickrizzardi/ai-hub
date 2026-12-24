import { afterAll, beforeAll, describe, expect, spyOn, test } from 'bun:test';
import { startFakeGithub } from './fakeGithub';
import type { FakeGithub } from './fakeGithub';
import { startHarness } from './harness';
import type { Harness } from './harness';
import { deliverSigned, settleDeliveries } from './webhookDelivery';

/*
 * The open pull requests the hub's own merge work reads (modules/githubPulls/openPulls.ts): from the
 * stored table, kept by signed deliveries, for a project whose webhook is verified; from GitHub for
 * one that is not. High tier: a merge decided on a wrong list merges, or never merges, the wrong
 * pull request.
 */

const SHA = 'a'.repeat(40);

let h: Harness;
let api: FakeGithub;
let slugCounter = 0;

beforeAll(async () => {
  api = startFakeGithub();
  h = await startHarness({ githubApi: api.url });
  spyOn(console, 'warn').mockImplementation(() => undefined);
});

afterAll(async () => {
  await settleDeliveries();
  await h.stop();
  await api.stop();
});

interface Repo {
  user: number;
  project: number;
  slug: string;
}

const newRepo = async (merge: 'gated' | 'never'): Promise<Repo> => {
  slugCounter += 1;
  const slug = `octo/stored${slugCounter}`;
  const user = await h.newUser();
  await h.newGitToken(user);
  const made = await h.newHubProject(user, `Stored ${slugCounter}`);
  const { default: Project } = await import('../database/models/Project');
  const row = await Project.findByPk(made.id);
  if (row === null) throw new Error('no project');
  await row.update({
    githubUrl: `https://github.com/${slug}`,
    gitApprovals: { ...row.gitApprovals, merge },
  });
  api.route('GET', `/repos/${slug}/pulls`, { body: [] });
  return { user, project: made.id, slug };
};

const listReads = (slug: string): number =>
  api.requests.filter(
    ({ method, path }) => method === 'GET' && path.startsWith(`/repos/${slug}/pulls?state=open`),
  ).length;

const deliverOpenPull = async (repo: Repo, number: number): Promise<void> => {
  await deliverSigned(repo.user, 'pull_request', {
    action: 'opened',
    repository: { full_name: repo.slug },
    pull_request: {
      number,
      state: 'open',
      title: `Pull request ${number}`,
      updated_at: new Date().toISOString(),
      html_url: `https://github.com/${repo.slug}/pull/${number}`,
      head: { sha: SHA, ref: `feature-${number}`, repo: { full_name: repo.slug } },
      base: { ref: 'main' },
    },
  });
};

const deliverCheckSuite = async (repo: Repo): Promise<void> => {
  await deliverSigned(repo.user, 'check_suite', {
    action: 'completed',
    repository: { full_name: repo.slug },
    check_suite: { head_sha: SHA },
  });
  await settleDeliveries();
};

const verified = async (repo: Repo, work: () => Promise<void>): Promise<void> => {
  const { setWebhookVerified } = await import('../modules/githubEvents');
  setWebhookVerified(repo.project, true);
  try {
    await work();
  } finally {
    setWebhookVerified(repo.project, false);
  }
};

describe('a signed check suite delivery evaluates the pull requests at its head', () => {
  test('High: a verified project listing its open pull requests from GitHub, or not finding the one the table holds', async () => {
    const repo = await newRepo('gated');
    await deliverOpenPull(repo, 1);
    await settleDeliveries();
    const before = api.requests.length;
    const reads = listReads(repo.slug);
    await verified(repo, async () => {
      await deliverCheckSuite(repo);
    });
    const evaluated = api.requests
      .slice(before)
      .some(({ path }) => path.startsWith(`/repos/${repo.slug}/`));
    expect([listReads(repo.slug) - reads, evaluated]).toEqual([0, true]);
  });

  test('High: an unverified project, whose table may be stale, not listing its open pull requests from GitHub', async () => {
    const repo = await newRepo('gated');
    await deliverOpenPull(repo, 1);
    await settleDeliveries();
    const reads = listReads(repo.slug);
    await deliverCheckSuite(repo);
    expect(listReads(repo.slug) - reads).toBeGreaterThan(0);
  });
});

describe('the verdict sweep releasing the waiting pull requests of a never-ask project', () => {
  const sweptReads = async (repo: Repo): Promise<number> => {
    const { sweepVerdicts } = await import('../modules/doorVerdict/sweep');
    const reads = listReads(repo.slug);
    await sweepVerdicts();
    return listReads(repo.slug) - reads;
  };

  test('High: the release step listing from GitHub for a verified project, or still listing for an unverified one', async () => {
    const repo = await newRepo('never');
    await deliverOpenPull(repo, 1);
    await settleDeliveries();
    const unverifiedReads = await sweptReads(repo);
    const verifiedReads = await verifiedSweptReads(repo);
    expect(unverifiedReads - verifiedReads).toBe(1);
  });

  const verifiedSweptReads = async (repo: Repo): Promise<number> => {
    let reads = 0;
    await verified(repo, async () => {
      reads = await sweptReads(repo);
    });
    return reads;
  };
});
