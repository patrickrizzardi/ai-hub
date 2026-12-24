import { Op, fn, col, where } from 'sequelize';
import * as v from 'valibot';
import Project from '../../database/models/Project';
import { evaluatePullSoon, evaluatePullsAtHeadSoon, withdrawForEndedPull } from '../autoMerge';
import { readWebhookSecret, SecretOpenError } from '../secrets';
import { signatureMatches } from './signature';

export interface Delivery {
  event: string | undefined;
  signature: string | undefined;
  rawBody: Buffer | string;
}

export type DeliveryAnswer =
  | { status: 200; handled: false; note: string }
  | { status: 202; handled: true }
  | { status: 401; error: string };

const UNSIGNED: DeliveryAnswer = { status: 401, error: 'Not signed by GitHub for this repository' };

const CI_EVENTS = ['check_suite', 'check_run', 'workflow_run'] as const;
type CiEvent = (typeof CI_EVENTS)[number];

const isCiEvent = (event: string): event is CiEvent => CI_EVENTS.some((known) => known === event);

const HeadOfCiSchema = v.object({
  action: v.string(),
  repository: v.object({ full_name: v.string() }),
  check_suite: v.optional(v.object({ head_sha: v.string() })),
  check_run: v.optional(v.object({ head_sha: v.string() })),
  workflow_run: v.optional(v.object({ head_sha: v.string() })),
});

const PullRequestEventSchema = v.object({
  action: v.string(),
  repository: v.object({ full_name: v.string() }),
  pull_request: v.object({ number: v.number(), merged: v.optional(v.boolean()) }),
});

const RepositoryOnlySchema = v.object({ repository: v.object({ full_name: v.string() }) });

const parseJson = (rawBody: Buffer | string): unknown => {
  try {
    return JSON.parse(rawBody.toString('utf8'));
  } catch {
    return null;
  }
};

const projectsOfRepository = async (slug: string): Promise<Array<Project>> =>
  Project.findAll({
    where: {
      [Op.and]: [
        where(fn('lower', col('githubUrl')), `https://github.com/${slug}`.toLowerCase()),
        { githubUrl: { [Op.ne]: null } },
      ],
    },
  });

const projectsSignedFor = async (
  projects: ReadonlyArray<Project>,
  delivery: Delivery,
): Promise<Array<Project>> => {
  const signed = new Map<number, boolean>();
  for (const { userId } of projects) {
    if (signed.has(userId)) continue;
    let secret: string | null = null;
    try {
      secret = await readWebhookSecret(userId);
    } catch (error) {
      if (!(error instanceof SecretOpenError)) throw error;
    }
    signed.set(
      userId,
      secret !== null && signatureMatches(secret, delivery.rawBody, delivery.signature),
    );
  }
  return projects.filter(({ userId }) => signed.get(userId) === true);
};

const handled = (): DeliveryAnswer => ({ status: 202, handled: true });

const ignored = (note: string): DeliveryAnswer => ({ status: 200, handled: false, note });

const handleCi = (
  event: CiEvent,
  body: unknown,
  projects: ReadonlyArray<Project>,
): DeliveryAnswer => {
  const parsed = v.safeParse(HeadOfCiSchema, body);
  if (!parsed.success) return ignored(`a ${event} delivery that names no head commit`);
  const { action, ...rest } = parsed.output;
  const headSha = rest[event]?.head_sha;
  if (action !== 'completed' || headSha === undefined) return ignored(`${event} ${action}`);
  for (const project of projects) evaluatePullsAtHeadSoon(project.userId, project.id, headSha);
  return handled();
};

const handlePullRequest = async (
  body: unknown,
  projects: ReadonlyArray<Project>,
): Promise<DeliveryAnswer> => {
  const parsed = v.safeParse(PullRequestEventSchema, body);
  if (!parsed.success) return ignored('a pull_request delivery that names no pull request');
  const { action, pull_request: pull } = parsed.output;
  if (action === 'ready_for_review' || action === 'synchronize') {
    for (const project of projects) evaluatePullSoon(project.userId, project.id, pull.number);
    return handled();
  }
  if (action === 'closed') {
    for (const project of projects) {
      await withdrawForEndedPull(
        project.userId,
        project.id,
        pull.number,
        pull.merged === true ? 'merged' : 'closed',
      );
    }
    return handled();
  }
  return ignored(`pull_request ${action}`);
};

export const receiveDelivery = async (delivery: Delivery): Promise<DeliveryAnswer> => {
  const body = parseJson(delivery.rawBody);
  const named = v.safeParse(RepositoryOnlySchema, body);
  if (!named.success) return UNSIGNED;
  const projects = await projectsSignedFor(
    await projectsOfRepository(named.output.repository.full_name),
    delivery,
  );
  if (projects.length === 0) return UNSIGNED;
  const { event = '' } = delivery;
  if (isCiEvent(event)) return handleCi(event, body, projects);
  if (event === 'pull_request') return handlePullRequest(body, projects);
  return ignored(event === 'ping' ? 'ping' : `${event} is not an event the hub acts on`);
};
