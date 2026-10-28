import type { YinzerFlow } from 'yinzerflow';
import { registerRunbookRoutes } from './runbooks';
import { registerRuleRoutes } from './rules';

// Every resource mounts under one group so the API shares a prefix. Authentication is not the
// group's job: requireUser is a global hook (hooks/index.ts) that covers every route.
export const registerRoutes = (app: YinzerFlow): void => {
  app.group('/api/v1', (api) => {
    registerRuleRoutes(api);
    registerRunbookRoutes(api);
  });
};
