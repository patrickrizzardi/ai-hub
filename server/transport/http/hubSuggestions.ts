import type { RouteGroup } from 'yinzerflow';
import * as v from 'valibot';
import {
  HubSuggestionCardSchema,
  HubSuggestionQuerySchema,
  HubSuggestionUpdateSchema,
} from '../../../shared/validation/HubSuggestion';
import type { HubSuggestionView } from '../../../shared/validation/HubSuggestion';
import {
  fileSuggestionCard,
  findSuggestion,
  findSuggestions,
  updateSuggestion,
} from '../../modules/board/hubSuggestions';
import type { AuthedContext } from '../hooks/auth';
import { idParam } from './params';

/*
 * /hub-suggestions: the owner's hub suggestions (shared/validation/HubSuggestion.ts has the shapes,
 * the routes and the status moves; modules/board/hubSuggestions.ts the rules). A PATCH or a card
 * answers with the suggestion whole, which the client swaps into its state, and reaches the owner's
 * other clients as a rowUpdated `hubSuggestion`. A stale version, or a move the suggestion's status
 * cannot take, answers 409 with `{ error, current }`. POST /hub-suggestions/:id/card makes a card
 * on the named project's board from an open suggestion and files the suggestion, in one transaction.
 * Every route here acts as the owner; agents file suggestions through suggest_hub_change.
 */

export const registerHubSuggestionRoutes = (api: RouteGroup): void => {
  api.get('/hub-suggestions', async (ctx: AuthedContext): Promise<Array<HubSuggestionView>> => {
    const { status } = v.parse(HubSuggestionQuerySchema, ctx.request.query);
    return findSuggestions(ctx.state.userId, { status });
  });

  api.get('/hub-suggestions/:id', async (ctx: AuthedContext): Promise<HubSuggestionView> =>
    findSuggestion(ctx.state.userId, idParam(ctx)),
  );

  api.patch('/hub-suggestions/:id', async (ctx: AuthedContext): Promise<HubSuggestionView> =>
    updateSuggestion(
      ctx.state.userId,
      idParam(ctx),
      v.parse(HubSuggestionUpdateSchema, ctx.request.body),
    ),
  );

  api.post('/hub-suggestions/:id/card', async (ctx: AuthedContext): Promise<HubSuggestionView> =>
    fileSuggestionCard(
      ctx.state.userId,
      idParam(ctx),
      v.parse(HubSuggestionCardSchema, ctx.request.body),
    ),
  );
};
