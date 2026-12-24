import { httpStatusCode } from 'yinzerflow';
import type { Context, RouteGroup } from 'yinzerflow';
import type { ErrorResponseBody } from '../../../shared/validation/ErrorResponse';
import { receiveDelivery } from '../../modules/githubWebhook/receive';
import type { DeliveryAnswer } from '../../modules/githubWebhook/receive';

const WEBHOOK_METHODS = 'POST';

const refuseMethod = (ctx: Context): ErrorResponseBody => {
  ctx.response.setStatusCode(httpStatusCode.methodNotAllowed);
  ctx.response.addHeaders({ allow: WEBHOOK_METHODS });
  return { error: 'Method not allowed' };
};

export const registerGithubWebhookRoutes = (api: RouteGroup): void => {
  api.post(
    '/webhooks/github',
    async (ctx: Context): Promise<DeliveryAnswer | ErrorResponseBody> => {
      const { headers, rawBody } = ctx.request;
      const answer = await receiveDelivery({
        event: headers['x-github-event'],
        signature: headers['x-hub-signature-256'],
        rawBody,
      });
      ctx.response.setStatusCode(answer.status);
      return answer.status === 401 ? { error: answer.error } : answer;
    },
  );
  api.get('/webhooks/github', refuseMethod);
  api.put('/webhooks/github', refuseMethod);
  api.patch('/webhooks/github', refuseMethod);
  api.delete('/webhooks/github', refuseMethod);
};
