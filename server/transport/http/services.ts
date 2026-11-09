import * as v from 'valibot';
import { httpStatusCode } from 'yinzerflow';
import type { RouteGroup } from 'yinzerflow';
import { SERVICE_NAME } from '../../../shared/validation/Services';
import type {
  ServiceInstanceView,
  ServiceSettingsUpdate,
  ServiceSettingsView,
  ServicesView,
  VersionCheck,
} from '../../../shared/validation/Services';
import { queryNumber } from '../../../shared/validation/queryNumber';
import type {
  AttachmentEditResult,
  AttachmentView,
  AttachPreview,
  DetachResult,
  ServiceVariableView,
} from '../../../shared/validation/ServiceAttachment';
import { refuseUnseen, viewFor } from '../../modules/services/instanceAccess';
import { serviceAttachments, serviceInstances } from '../../modules/services/services';
import {
  checkVersion,
  findServiceSettings,
  findServicesView,
  updateServiceSettings,
  updateServicesSettings,
} from '../../modules/services/settings';
import type { AuthedContext } from '../hooks/auth';
import { idParam } from './params';

/*
 * /services and /service-instances (shared/validation/Services.ts has every route and answer): the
 * catalog's settings, the idle timeout, and the instances with their start, stop and wipe. The
 * instances are the ones the caller sees (modules/services/instanceAccess.ts): another account's
 * answers 404 like one that does not exist, and a wipe of one a project of another account attaches
 * is refused. A start, stop or wipe answers 202 with the instance once the action has begun; how it
 * ends arrives as a serviceInstance rowUpdated on the socket of each account that sees it. Errors
 * from the services module map in transport/errors.ts.
 *
 * A project's attachments, /projects/:id/service-attachments and /service-attachments/:id, and the
 * variables they give, /secrets/service-variables (shared/validation/ServiceAttachment.ts has every
 * route and answer): the caller's own projects only, another's answering 404 like one that does not
 * exist. Attach and edit answer once the service has made what they ask, so they can take as long as
 * an instance's start.
 *
 * Any signed-in user may change the catalog's settings and the idle timeout; the hub has no owner
 * or admin role yet (.claude/plans/parked.md, "Any signed-in user may change the hub's settings").
 */

const ServiceParamSchema = v.pipe(v.string(), v.regex(SERVICE_NAME, 'Not a service'));

const VariablesQuerySchema = v.object({
  projectId: v.optional(queryNumber('projectId', 1, Number.MAX_SAFE_INTEGER)),
});

const serviceParam = (ctx: AuthedContext): string =>
  v.parse(ServiceParamSchema, ctx.request.params?.['service']);

export const registerServiceRoutes = (api: RouteGroup): void => {
  api.get('/services', async (_ctx: AuthedContext): Promise<ServicesView> => findServicesView());

  api.patch('/services', async (ctx: AuthedContext): Promise<ServicesView> =>
    updateServicesSettings(ctx.request.body),
  );

  api.get('/services/:service', async (ctx: AuthedContext): Promise<ServiceSettingsView> =>
    findServiceSettings(serviceParam(ctx)),
  );

  api.patch('/services/:service', async (ctx: AuthedContext): Promise<ServiceSettingsUpdate> =>
    updateServiceSettings(serviceParam(ctx), ctx.request.body),
  );

  api.post('/services/:service/check-version', async (ctx: AuthedContext): Promise<VersionCheck> =>
    checkVersion(serviceParam(ctx), ctx.request.body),
  );

  api.get(
    '/projects/:id/service-attachments',
    async (ctx: AuthedContext): Promise<Array<AttachmentView>> =>
      serviceAttachments().list(ctx.state.userId, idParam(ctx)),
  );

  api.post(
    '/projects/:id/service-attachments/preview',
    async (ctx: AuthedContext): Promise<AttachPreview> =>
      serviceAttachments().preview(ctx.state.userId, idParam(ctx), ctx.request.body),
  );

  api.post(
    '/projects/:id/service-attachments',
    async (ctx: AuthedContext): Promise<AttachmentView> => {
      const view = await serviceAttachments().attach(
        ctx.state.userId,
        idParam(ctx),
        ctx.request.body,
      );
      ctx.response.setStatusCode(httpStatusCode.created);
      return view;
    },
  );

  api.get('/service-attachments', async (ctx: AuthedContext): Promise<Array<AttachmentView>> =>
    serviceAttachments().listAll(ctx.state.userId),
  );

  api.patch('/service-attachments/:id', async (ctx: AuthedContext): Promise<AttachmentEditResult> =>
    serviceAttachments().update(ctx.state.userId, idParam(ctx), ctx.request.body),
  );

  api.delete('/service-attachments/:id', async (ctx: AuthedContext): Promise<DetachResult> =>
    serviceAttachments().detach(ctx.state.userId, idParam(ctx)),
  );

  api.get(
    '/secrets/service-variables',
    async (ctx: AuthedContext): Promise<Array<ServiceVariableView>> => {
      const { projectId } = v.parse(VariablesQuerySchema, ctx.request.query ?? {});
      return serviceAttachments().serviceVariables(ctx.state.userId, projectId ?? null);
    },
  );

  api.get('/service-instances', async (ctx: AuthedContext): Promise<Array<ServiceInstanceView>> => {
    const { userId } = ctx.state;
    const views = await serviceInstances().listFor(userId);
    return Promise.all(views.map(async (view) => viewFor(userId, view)));
  });

  for (const verb of ['start', 'stop', 'wipe'] as const) {
    api.post(
      `/service-instances/:id/${verb}`,
      async (ctx: AuthedContext): Promise<ServiceInstanceView> => {
        const instances = serviceInstances();
        const id = idParam(ctx);
        const { userId } = ctx.state;
        await refuseUnseen(userId, id);
        const { begun, done } = verb === 'wipe' ? instances.wipe(id, userId) : instances[verb](id);
        // how it ends reaches the clients as a rowUpdated; a failure after the action began is on
        // the row and logged here, and a refusal before it began is this request's answer
        let began = false;
        begun.then(
          () => {
            began = true;
          },
          () => undefined,
        );
        done.catch((error: unknown) => {
          if (began) console.warn(`Service instance ${id}: ${verb} failed`, error);
        });
        const view = await begun;
        ctx.response.setStatusCode(httpStatusCode.accepted);
        return viewFor(userId, view);
      },
    );
  }
};
