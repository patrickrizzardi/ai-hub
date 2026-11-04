import * as v from 'valibot';
import { httpStatusCode } from 'yinzerflow';
import type { RouteGroup } from 'yinzerflow';
import { SERVICE_NAME } from '../../../shared/validation/Services';
import type {
  ServiceInstanceView,
  ServiceSettingsView,
  ServicesView,
} from '../../../shared/validation/Services';
import { serviceInstances } from '../../modules/services/services';
import {
  findServiceSettings,
  findServicesView,
  updateServiceSettings,
  updateServicesSettings,
} from '../../modules/services/settings';
import type { AuthedContext } from '../hooks/auth';
import { idParam } from './params';

/*
 * /services and /service-instances (shared/validation/Services.ts has every route and answer): the
 * catalog's settings, the idle timeout, and the instances with their start, stop and wipe. A start,
 * stop or wipe answers 202 with the instance once the action has begun; how it ends arrives as a
 * serviceInstance rowUpdated on every client's socket. Errors from the services module map in
 * transport/errors.ts.
 *
 * Any signed-in user may change them; the hub has one owner today (.claude/plans/parked.md, "Any
 * signed-in user may change the hub's settings").
 */

const ServiceParamSchema = v.pipe(v.string(), v.regex(SERVICE_NAME, 'Not a service'));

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

  api.patch('/services/:service', async (ctx: AuthedContext): Promise<ServiceSettingsView> =>
    updateServiceSettings(serviceParam(ctx), ctx.request.body),
  );

  api.get('/service-instances', async (_ctx: AuthedContext): Promise<Array<ServiceInstanceView>> =>
    serviceInstances().list(),
  );

  for (const verb of ['start', 'stop', 'wipe'] as const) {
    api.post(
      `/service-instances/:id/${verb}`,
      async (ctx: AuthedContext): Promise<ServiceInstanceView> => {
        const instances = serviceInstances();
        const id = idParam(ctx);
        const { begun, done } = instances[verb](id);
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
        return view;
      },
    );
  }
};
