import * as v from 'valibot';
import { httpStatusCode } from 'yinzerflow';
import type { RouteGroup } from 'yinzerflow';
import { TOOLCHAIN_NAME } from '../../../shared/validation/Toolchains';
import type {
  ProjectMissingToolchainsView,
  ProjectToolchainsView,
  ToolchainRequestSetting,
  ToolchainsView,
  ToolchainVersionAdded,
  ToolchainVersionCheck,
  ToolchainView,
} from '../../../shared/validation/Toolchains';
import { findMissingToolchains } from '../../modules/toolchains/repoNeedsRead';
import {
  addToolchainVersion,
  checkToolchainVersion,
  findProjectToolchains,
  findToolchainsView,
  installToolchainVersion,
  removeToolchainFiles,
  removeToolchainVersion,
  replaceProjectToolchains,
  setToolchainEnabled,
} from '../../modules/toolchains/settings';
import {
  changeToolchainRequestSetting,
  findToolchainRequestSetting,
} from '../../modules/sessions/toolchainRequestSetting';
import type { AuthedContext } from '../hooks/auth';
import { idParam } from './params';

/*
 * /toolchains and /projects/:id/toolchains (shared/validation/Toolchains.ts has every route and
 * answer): the catalog with the owner's settings and each version's install state, the versions'
 * install and file removal, and a project's picks. Every write answers the full row; an install
 * answers 202 once it has begun, and its end arrives as a toolchain rowUpdated on every client's
 * socket. A version is looked up before it is added with a POST to check-version (a body, so the
 * version is not in a URL), which saves and publishes nothing. Errors from the toolchains module
 * map in transport/errors.ts.
 *
 * The settings are the hub's: any signed-in user may change them, as Services' (the hub has one
 * owner today; .claude/plans/parked.md, "Any signed-in user may change the hub's settings"). A
 * project's picks are its owner's alone, another's project answering 404 like one that does not
 * exist.
 */

const ToolchainParamSchema = v.pipe(v.string(), v.regex(TOOLCHAIN_NAME, 'Not a toolchain'));

const toolchainParam = (ctx: AuthedContext): string =>
  v.parse(ToolchainParamSchema, ctx.request.params?.['toolchain']);

// checked by the module against the toolchain's own form
const versionParam = (ctx: AuthedContext): unknown => ctx.request.params?.['version'];

export const registerToolchainRoutes = (api: RouteGroup): void => {
  api.get('/toolchains', async (_ctx: AuthedContext): Promise<ToolchainsView> =>
    findToolchainsView(),
  );

  api.patch('/toolchains/:toolchain', async (ctx: AuthedContext): Promise<ToolchainView> =>
    setToolchainEnabled(toolchainParam(ctx), ctx.request.body),
  );

  api.post(
    '/toolchains/:toolchain/versions',
    async (ctx: AuthedContext): Promise<ToolchainVersionAdded> => {
      const added = await addToolchainVersion(toolchainParam(ctx), ctx.request.body);
      ctx.response.setStatusCode(httpStatusCode.created);
      return added;
    },
  );

  api.post(
    '/toolchains/:toolchain/check-version',
    async (ctx: AuthedContext): Promise<ToolchainVersionCheck> =>
      checkToolchainVersion(toolchainParam(ctx), ctx.request.body),
  );

  api.delete(
    '/toolchains/:toolchain/versions/:version',
    async (ctx: AuthedContext): Promise<ToolchainView> =>
      removeToolchainVersion(toolchainParam(ctx), versionParam(ctx)),
  );

  api.post(
    '/toolchains/:toolchain/versions/:version/install',
    async (ctx: AuthedContext): Promise<ToolchainView> => {
      const view = await installToolchainVersion(toolchainParam(ctx), versionParam(ctx));
      ctx.response.setStatusCode(httpStatusCode.accepted);
      return view;
    },
  );

  api.delete(
    '/toolchains/:toolchain/versions/:version/files',
    async (ctx: AuthedContext): Promise<ToolchainView> =>
      removeToolchainFiles(toolchainParam(ctx), versionParam(ctx)),
  );

  api.get('/projects/:id/toolchains', async (ctx: AuthedContext): Promise<ProjectToolchainsView> =>
    findProjectToolchains(ctx.state.userId, idParam(ctx)),
  );

  api.get(
    '/projects/:id/toolchains/missing',
    async (ctx: AuthedContext): Promise<ProjectMissingToolchainsView> =>
      findMissingToolchains(ctx.state.userId, idParam(ctx)),
  );

  api.put('/projects/:id/toolchains', async (ctx: AuthedContext): Promise<ProjectToolchainsView> =>
    replaceProjectToolchains(ctx.state.userId, idParam(ctx), ctx.request.body),
  );

  // the owner's "can ask for toolchains" switch for an agent; off withdraws its waiting requests
  api.get(
    '/agents/:id/toolchain-request-setting',
    async (ctx: AuthedContext): Promise<ToolchainRequestSetting> =>
      findToolchainRequestSetting(ctx.state.userId, idParam(ctx)),
  );

  api.put(
    '/agents/:id/toolchain-request-setting',
    async (ctx: AuthedContext): Promise<ToolchainRequestSetting> =>
      changeToolchainRequestSetting(ctx.state.userId, idParam(ctx), ctx.request.body),
  );
};
