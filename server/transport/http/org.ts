import { httpStatusCode } from 'yinzerflow';
import type { RouteGroup } from 'yinzerflow';
import {
  postGroupAssign,
  putGroupProjects,
  removeGroup,
  removeSeat,
} from '../../modules/org/groupAnswers';
import { createGroup, renameGroup } from '../../modules/org/groups';
import {
  createLine,
  createOwnerLine,
  createSeat,
  deleteLine,
  deleteOwnerLine,
  findChart,
  updateLine,
  updateSeat,
} from '../../modules/org/org';
import { findOrgVerifiers, putOrgVerifiers } from '../../modules/org/verifiers';
import type {
  OrgChartView,
  OrgGroupAssignAnswer,
  OrgGroupDeleteAnswer,
  OrgSeatDeleteAnswer,
  OrgGroupProjectsAnswer,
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
 * the rest stay) and removed with DELETE; a seat's DELETE answers 200 {agents}, the agent rows of
 * those whose projects changed with it (its agent, when its group gave it any, as below). An owner line is created with POST and removed with
 * DELETE; it has nothing to change. Every write answers with the full row, which the client
 * swaps into its chart, and sends no websocket message. The one chart change that is not a
 * client's own, an approved write_org request, pushes the whole chart as a rowUpdated orgChart and
 * the rows of the agents whose projects its group edits changed as rowUpdated agent
 * (library/changeKinds.ts). A delegate line (drawn with POST, or changed to one with PATCH) onto a seat that
 * already has a leader adds another leader and deletes nothing: a seat can have several. A line the
 * chart's rules refuse answers 409 with the reason to show; an unknown or
 * someone else's seat, line, owner line or agent answers 404, and a second owner line to one seat
 * answers 409.
 *
 * A group (a named box round seats; it tells an agent nothing, and the one thing it grants is the
 * projects linked to it, which every agent whose seat is in it may use) is created with
 * POST /org/groups {name} and renamed with PATCH /org/groups/:id {name}, each answering the group
 * row. DELETE /org/groups/:id ungroups its seats (the database sets their groupId to null) and
 * drops its project links, and answers 200 {agents}. POST /org/groups/assign {seatIds, groupId |
 * null} puts many seats in one group, or in none, in one call, and answers 200 {seats, agents}: the
 * updated seat rows by id; a seat is in at most one group. PUT /org/groups/projects {groupIds,
 * changes: {projects: {add, remove}}} links projects to groups and unlinks them, all or nothing, and
 * answers 200 {groups, agents}: the groups named as they are after, by id. `agents` in all three
 * are the full agent rows (as GET /agents sends them) of the agents whose projects changed, by id;
 * an agent's `groupProjects` is what reaches it through its group (modules/org/groupAnswers.ts).
 * Group writes send no websocket message either (an approved write_org request does, above); GET /org carries `groups` (each with its
 * `projectIds`) and each seat's `groupId`. A duplicate name (ignoring case) answers 409; an unknown or someone else's group or
 * seat or project answers 404 naming it; an empty or over-60-character name answers 400.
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

  api.delete('/org/seats/:id', async (ctx: AuthedContext): Promise<OrgSeatDeleteAnswer> =>
    removeSeat(ctx.state.userId, idParam(ctx)),
  );

  api.post('/org/groups', async (ctx: AuthedContext): Promise<OrgGroupView> => {
    const group = await createGroup(ctx.state.userId, ctx.request.body);
    ctx.response.setStatusCode(httpStatusCode.created);
    return group;
  });

  api.post('/org/groups/assign', async (ctx: AuthedContext): Promise<OrgGroupAssignAnswer> =>
    postGroupAssign(ctx.state.userId, ctx.request.body),
  );

  // Registered before /org/groups/:id so "projects" is never read as an id.
  api.put('/org/groups/projects', async (ctx: AuthedContext): Promise<OrgGroupProjectsAnswer> =>
    putGroupProjects(ctx.state.userId, ctx.request.body),
  );

  api.patch('/org/groups/:id', async (ctx: AuthedContext): Promise<OrgGroupView> =>
    renameGroup(ctx.state.userId, idParam(ctx), ctx.request.body),
  );

  api.delete('/org/groups/:id', async (ctx: AuthedContext): Promise<OrgGroupDeleteAnswer> =>
    removeGroup(ctx.state.userId, idParam(ctx)),
  );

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
