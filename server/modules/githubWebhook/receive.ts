import { Op, fn, col, where } from 'sequelize';
import * as v from 'valibot';
import Project from '../../database/models/Project';
import { readWebhookSecret, SecretOpenError } from '../secrets';
import { signatureMatches } from './signature';

import { handleCi, isCiEvent } from './ciDelivery';
import { handlePullRequest } from './pullDelivery';
import { handled, ignored } from './answer';
import type { DeliveryAnswer } from './answer';
import { refreshAfterPushSoon } from './pushDelivery';

export type { DeliveryAnswer } from './answer';

export interface Delivery {
  event: string | undefined;
  signature: string | undefined;
  rawBody: Buffer | string;
}

const UNSIGNED: DeliveryAnswer = { status: 401, error: 'Not signed by GitHub for this repository' };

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
  if (event === 'push') {
    for (const { userId, id } of projects) refreshAfterPushSoon(userId, id);
    return handled();
  }
  return ignored(event === 'ping' ? 'ping' : `${event} is not an event the hub acts on`);
};
