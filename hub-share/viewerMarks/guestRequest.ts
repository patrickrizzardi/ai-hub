import type { LayerContext } from './types';

export const guestHeaders = (context: LayerContext): Record<string, string> =>
  context.identity === 'guest' ? { 'X-Guest-Id': context.guest.id } : {};
