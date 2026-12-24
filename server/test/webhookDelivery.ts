import { receiveDelivery } from '../modules/githubWebhook/receive';
import type { DeliveryAnswer } from '../modules/githubWebhook/receive';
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

export const until = async (done: () => boolean, withinMs = 5_000): Promise<void> => {
  const deadline = Date.now() + withinMs;
  while (!done()) {
    if (Date.now() > deadline) throw new Error('the awaited event did not come in time');
    await Bun.sleep(25);
  }
};

export const settleDeliveries = async (): Promise<void> => {
  const { whenCoalescedWorkSettles } = await import('../modules/githubEvents');
  const { whenEvaluationsSettle } = await import('../modules/autoMerge');
  await whenCoalescedWorkSettles();
  await whenEvaluationsSettle();
};
