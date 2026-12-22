import type { RouteGroup } from 'yinzerflow';
import { registerQuestionRoutes } from './questions';
import { registerReactionRoutes } from './reactions';

export const registerChatExchangeRoutes = (api: RouteGroup): void => {
  registerQuestionRoutes(api);
  registerReactionRoutes(api);
};
