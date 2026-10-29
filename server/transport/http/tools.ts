import type { RouteGroup } from 'yinzerflow';
import { toolCatalog } from '../../modules/library/toolCatalog';

// /tools: the catalog the agent editor's tool picker shows. The same for every user.
export const registerToolRoutes = (api: RouteGroup): void => {
  api.get('/tools', () => toolCatalog());
};
