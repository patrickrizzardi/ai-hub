import type { RouteGroup } from 'yinzerflow';
import type {
  RuleConflictViews,
  UnimportableCheck,
  UnimportableDismissResult,
  UnimportableFixResult,
  UnimportableRuleCard,
  UnimportableRuleCards,
} from '../../../shared/validation/RuleSync';
import { listOpenConflicts } from '../../modules/rulesSync/conflictList';
import {
  checkUnimportableFields,
  dismissUnimportable,
  findUnimportableCard,
  fixUnimportable,
  listUnimportableCards,
} from '../../modules/rulesSync/unimportable';
import type { AuthedContext } from '../hooks/auth';
import { idParam } from './params';

/*
 * /rule-sync/conflicts and /rule-sync/unimportable (shared/validation/RuleSync.ts has every route and answer): the owner's
 * answers to the rules sync's cards for a rule file the hub cannot import. A thin layer: each handler
 * calls one module function with the caller's user id, so another user's card is a 404; the module
 * validates the body and what it throws is turned into a response by onError (transport/errors.ts).
 */
export const registerRuleSyncRoutes = (api: RouteGroup): void => {
  api.get('/rule-sync/conflicts', async (ctx: AuthedContext): Promise<RuleConflictViews> =>
    listOpenConflicts(ctx.state.userId),
  );

  api.get('/rule-sync/unimportable', async (ctx: AuthedContext): Promise<UnimportableRuleCards> =>
    listUnimportableCards(ctx.state.userId),
  );

  api.get(
    '/rule-sync/unimportable/:taskId',
    async (ctx: AuthedContext): Promise<UnimportableRuleCard> =>
      findUnimportableCard(ctx.state.userId, idParam(ctx, 'taskId')),
  );

  api.post(
    '/rule-sync/unimportable/:taskId/check',
    async (ctx: AuthedContext): Promise<UnimportableCheck> =>
      checkUnimportableFields(ctx.state.userId, idParam(ctx, 'taskId'), ctx.request.body),
  );

  api.post(
    '/rule-sync/unimportable/:taskId/fix',
    async (ctx: AuthedContext): Promise<UnimportableFixResult> =>
      fixUnimportable(ctx.state.userId, idParam(ctx, 'taskId'), ctx.request.body),
  );

  api.post(
    '/rule-sync/unimportable/:taskId/dismiss',
    async (ctx: AuthedContext): Promise<UnimportableDismissResult> =>
      dismissUnimportable(ctx.state.userId, idParam(ctx, 'taskId')),
  );
};
