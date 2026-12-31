import { receiveDelivery } from '../modules/githubWebhook/receive';
import type { DeliveryAnswer } from '../modules/githubWebhook/receive';
import * as polling from './polling';
import { signatureOf } from '../modules/githubWebhook/signature';
import { ensureWebhookSecret } from '../modules/secrets/webhookSecret';

export const deliverSigned = async (
  userId: number,
  event: string,
  payload: object,
): Promise<DeliveryAnswer> => {
  const rawBody = JSON.stringify(payload);
  const secret = await ensureWebhookSecret(userId);
  return receiveDelivery({ event, signature: signatureOf(secret, rawBody), rawBody });
};

export const until = async (done: () => boolean, withinMs = 5_000): Promise<void> =>
  polling.until(done, { timeoutMs: withinMs, intervalMs: 25, what: 'the awaited event' });

export const settleDeliveries = async (): Promise<void> => {
  const { whenCoalescedWorkSettles } = await import('../modules/githubEvents');
  const { whenEvaluationsSettle } = await import('../modules/autoMerge');
  await whenCoalescedWorkSettles();
  await whenEvaluationsSettle();
};
