import type { HandlerCallback } from 'yinzerflow';

export const announceConnectionClose: HandlerCallback = (ctx) => {
  if (ctx.request.headers['upgrade'] !== undefined) return undefined;
  ctx.response.addHeaders({ Connection: 'close' });
  return undefined;
};
