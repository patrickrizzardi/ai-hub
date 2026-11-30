import { httpStatusCode } from 'yinzerflow';
import type { RouteGroup } from 'yinzerflow';
import {
  assignSeatsToGroup,
  createGroup,
  deleteGroup,
  renameGroup,
} from '../../modules/org/groups';
import {
  createLine,
  createOwnerLine,
  createSeat,
  deleteLine,
  deleteOwnerLine,
  deleteSeat,
  findChart,
  updateLine,
  updateSeat,
} from '../../modules/org/org';
import { findOrgVerifiers, putOrgVerifiers } from '../../modules/org/verifiers';
import type {
  OrgChartView,
  OrgGroupView,
  OrgLineView,
  OrgOwnerLineView,
  OrgSeatView,
  OrgVerifiersView,
} from '../../../shared/validation/Org';
import type { AuthedContext } from '../hooks/auth';
import { idParam } from './params';

/*
 * /org: the user's org chart (shared/validation/Org.ts, modules/org/org.ts). GET /org returns the
 * whole chart; seats and lines are created with POST, changed with PATCH (the fields named change,
 * the rest stay) and removed with DELETE. An owner line is created with POST and removed with
 * DELETE; it has nothing to change. Every write answers with the full row, which the client
 * swaps into its chart, and sends no websocket message. The one chart change that is not a
 * client's own, an approved write_org request, pushes the whole chart as a rowUpdated orgChart
 * (library/changeKinds.ts). A delegate line (drawn with POST, or changed to one with PATCH) onto a seat that
 * already has a leader adds another leader and deletes nothing: a seat can have several. A line the
 * chart's rules refuse answers 409 with the reason to show; an unknown or
 * someone else's seat, line, owner line or agent answers 404, and a second owner line to one seat
 * answers 409.
 *
 * A group (a named box round seats; cosmetic, nothing an agent is told or may do reads it) is
 * created with POST /org/groups {name} and renamed with PATCH /org/groups/:id {name}, each
 * answering the group row; DELETE /org/groups/:id ungroups its seats (the database sets their
 * groupId to null). POST /org/groups/assign {seatIds, groupId | null} puts many seats in one group,
 * or in none, in one call, and answers the updated seat rows by id (200); a seat is in at most one
 * group. Group writes send no websocket message either; GET /org carries `groups` and each seat's
 * `groupId`. A duplicate name (ignoring case) answers 409; an unknown or someone else's group or
 * seat answers 404 naming it; an empty or over-60-character name answers 400.
 *
 * GET /org/verifiers answers the org's allowed verifier agents (modules/org/verifiers.ts); PUT takes
 * the whole list, replaces it and answers the full setting. An id that is not one of the user's
 * agents answers 404; GET leaves such ids out, so the list it answers can be sent back unchanged.
 */
export const registerOrgRoutes = (api: RouteGroup): void => {
  api.get('/org', async (ctx: AuthedContext): Promise<OrgChartView> => findChart(ctx.state.userId));

  api.get('/org/verifiers', async (ctx: AuthedContext): Promise<OrgVerifiersView> =>
    findOrgVerifiers(ctx.state.userId),
  );

  api.put('/org/verifiers', async (ctx: AuthedContext): Promise<OrgVerifiersView> =>
    putOrgVerifiers(ctx.state.userId, ctx.request.body),
  );

  api.post('/org/seats', async (ctx: AuthedContext): Promise<OrgSeatView> => {
    const seat = await createSeat(ctx.state.userId, ctx.request.body);
    ctx.response.setStatusCode(httpStatusCode.created);
    return seat;
  });

  api.patch('/org/seats/:id', async (ctx: AuthedContext): Promise<OrgSeatView> =>
    updateSeat(ctx.state.userId, idParam(ctx), ctx.request.body),
  );

  api.delete('/org/seats/:id', async (ctx: AuthedContext) => {
    await deleteSeat(ctx.state.userId, idParam(ctx));
    ctx.response.setStatusCode(httpStatusCode.noContent);
  });

  api.post('/org/groups', async (ctx: AuthedContext): Promise<OrgGroupView> => {
    const group = await createGroup(ctx.state.userId, ctx.request.body);
    ctx.response.setStatusCode(httpStatusCode.created);
    return group;
  });

  api.post('/org/groups/assign', async (ctx: AuthedContext): Promise<Array<OrgSeatView>> =>
    assignSeatsToGroup(ctx.state.userId, ctx.request.body),
  );

  api.patch('/org/groups/:id', async (ctx: AuthedContext): Promise<OrgGroupView> =>
    renameGroup(ctx.state.userId, idParam(ctx), ctx.request.body),
  );

  api.delete('/org/groups/:id', async (ctx: AuthedContext) => {
    await deleteGroup(ctx.state.userId, idParam(ctx));
    ctx.response.setStatusCode(httpStatusCode.noContent);
  });

  api.post('/org/lines', async (ctx: AuthedContext): Promise<OrgLineView> => {
    const line = await createLine(ctx.state.userId, ctx.request.body);
    ctx.response.setStatusCode(httpStatusCode.created);
    return line;
  });

  api.patch('/org/lines/:id', async (ctx: AuthedContext): Promise<OrgLineView> =>
    updateLine(ctx.state.userId, idParam(ctx), ctx.request.body),
  );

  api.delete('/org/lines/:id', async (ctx: AuthedContext) => {
    await deleteLine(ctx.state.userId, idParam(ctx));
    ctx.response.setStatusCode(httpStatusCode.noContent);
  });

  api.post('/org/owner-lines', async (ctx: AuthedContext): Promise<OrgOwnerLineView> => {
    const line = await createOwnerLine(ctx.state.userId, ctx.request.body);
    ctx.response.setStatusCode(httpStatusCode.created);
    return line;
  });

  api.delete('/org/owner-lines/:id', async (ctx: AuthedContext) => {
    await deleteOwnerLine(ctx.state.userId, idParam(ctx));
    ctx.response.setStatusCode(httpStatusCode.noContent);
  });
};
