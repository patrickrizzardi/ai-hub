import type { RouteGroup } from 'yinzerflow';
import { registerQuestionRoutes } from './questions';
import { registerReactionRoutes } from './reactions';
import { registerWalkthroughRoutes } from './walkthroughs';

export const registerChatExchangeRoutes = (api: RouteGroup): void => {
  registerQuestionRoutes(api);
  registerReactionRoutes(api);
  registerWalkthroughRoutes(api);
};
