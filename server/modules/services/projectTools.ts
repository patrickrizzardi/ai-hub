import Project from '../../database/models/Project';
import type {
  AttachmentFailureKind,
  AttachmentScope,
  EnvValueKind,
} from '../../../shared/validation/ServiceAttachment';
import type { ServiceInstanceView } from '../../../shared/validation/Services';
import { loadRedactor } from '../secrets/userRedactor';
import type { Attachments, Loaded } from './attachments';
import { refuseBroken } from './attachmentProvision';
import { loadAll } from './attachmentRows';
import { viewsOf } from './attachmentViews';
import { untilAborted } from './containers';
import { namesOf, ServicesError } from './errors';
import { sessionDatabase } from './names';

/*
 * What the hub tools services_status and services_start (claude/tools/services.ts,
 * sessions/hubServices.ts) read and do, for one session's project (docs/services.md, "Hub tools").
 * The caller hands in the user, the project and the session, all fixed by the hub; every row is
 * loaded for that project and that user together, so nothing of another project or another user
 * is reachable from here, whatever an agent passes as `service`.
 *
 * What is returned holds no value a launch hands the agent: the variables are names with the kind
 * of value each carries, never the value or the instance's address. The few free-text fields (an
 * instance's failure with the container's last log lines, an attachment's failure, a refusal)
 * were scrubbed of the instance's admin password and the project user's when they were stored;
 * every one is scrubbed again here with the user's whole redactor (the sealed service passwords
 * among the values it holds), so a text a later change stores without scrubbing still leaves clean.
 *
 * Starting goes through the one door, Instances.ensureRunning, the call a launch makes for each
 * instance (runtimeEnv.ts projectRuntimeEnv), and takes no lease: the running step already holds a
 * beaten lease on every instance its project attached when it began (keeper.ts hold, released by
 * the turn), which this call neither adds to nor drops. A service attached after the step began is
 * started and left with no lease, as the Start button leaves it: its idle timer starts when it is
 * up. After the starts, an attachment whose user or databases could not be made is tried once more
 * (attachmentProvision.ts refuseBroken), as a launch does, since a running instance's start hooks
 * do not run again.
 */

export interface ServiceVariable {
  name: string;
  carries: EnvValueKind;
  // the database it names, as this session reaches it; null for a kind that names none
  database: string | null;
}

export interface ServiceEntry {
  // the catalog name, as the tool's `service` field takes it, and its label
  service: string;
  label: string;
  version: string;
  scope: AttachmentScope;
  state: ServiceInstanceView['state'];
  // a failed instance's last start: the reason, then the container's last log lines, scrubbed
  startFailure: string | null;
  // as this session reaches them: a session-scoped attachment's names carry the session's suffix
  databases: Array<string>;
  variables: Array<ServiceVariable>;
  notes: Array<string>;
  attachmentFailure: { cause: string; kind: AttachmentFailureKind } | null;
  // this project's sessions that hold the instance now, and whether this session is one of them
  sessionsHolding: number;
  heldByThisSession: boolean;
  // set by a start: why it did not come up when `startFailure` does not say (a service switched
  // off, a version no longer allowed, an attachment that failed again)
  problem: string | null;
}

export interface ProjectServices {
  // null when the session has no project (or its project is gone)
  project: { id: number; name: string } | null;
  entries: Array<ServiceEntry>;
}

export interface StartResult extends ProjectServices {
  // true when the wait ran out with a start still going on
  cutOff: boolean;
}

export interface StartOptions {
  // a catalog name, to start only that service's attachments
  service?: string | undefined;
  // the call's abort: its Stop or timeout
  signal?: AbortSignal | undefined;
  // the longest the call waits before it answers with what is still starting
  waitMs: number;
}

export interface ProjectTools {
  status: (target: Target) => Promise<ProjectServices>;
  start: (target: Target, options: StartOptions) => Promise<StartResult>;
}

// Whose project is read: all three are the hub's, fixed for the run.
export interface Target {
  userId: number;
  // null when the session has no project
  projectId: number | null;
  sessionId: string;
}

const GENERIC_PROBLEM = 'The hub could not start it. Try again later.';

export const createProjectTools = (attachments: Attachments): ProjectTools => {
  const { ctx } = attachments;
  const { instances } = ctx;

  const projectOf = async (target: Target): Promise<ProjectServices['project']> => {
    if (target.projectId === null) return null;
    const found = await Project.findOne({
      where: { id: target.projectId, userId: target.userId },
      attributes: ['id', 'name'],
    });
    return found === null ? null : { id: found.id, name: found.name };
  };

  const entriesOf = async (
    { userId, sessionId }: Target,
    rows: ReadonlyArray<Loaded>,
    problems: ReadonlyMap<number, string>,
  ): Promise<Array<ServiceEntry>> => {
    if (rows.length === 0) return [];
    const [views, redactor] = await Promise.all([viewsOf(ctx, rows), loadRedactor(userId)]);
    const scrub = redactor.text;
    return views.map((view) => {
      const named = (name: string): string =>
        view.scope === 'session' ? sessionDatabase(name, sessionId) : name;
      const problem = problems.get(view.id);
      return {
        service: view.service,
        label: view.label,
        version: view.version,
        scope: view.scope,
        state: view.instance.state,
        startFailure:
          view.instance.state === 'failed' && view.instance.failure !== null
            ? scrub(view.instance.failure)
            : null,
        databases: view.databases.map(named),
        variables: view.env.map(({ envName, carries, database }) => ({
          name: envName,
          carries,
          database: database === null ? null : named(database),
        })),
        notes: view.notes,
        attachmentFailure:
          view.failure === null || view.failureKind === null
            ? null
            : { cause: scrub(view.failure), kind: view.failureKind },
        sessionsHolding: view.sessionsUsing.length,
        heldByThisSession: view.sessionsUsing.some(({ id }) => id === sessionId),
        problem: problem === undefined ? null : scrub(problem),
      };
    });
  };

  const status: ProjectTools['status'] = async (target) => {
    const project = await projectOf(target);
    if (project === null) return { project: null, entries: [] };
    const rows = await loadAll({ projectId: project.id, userId: target.userId });
    return { project, entries: await entriesOf(target, rows, new Map()) };
  };

  // What stopped a start, when the instance's own failure does not say: a refusal of the services
  // module is written for the user; anything else is logged and answered with a fixed text.
  const problemOf = (error: unknown): string | null => {
    if (error instanceof ServicesError) {
      // a failed start is on the instance row, with the container's log lines
      return error.code === 'startFailed' ? null : error.message;
    }
    console.error('A services_start call could not start an instance', error);
    return GENERIC_PROBLEM;
  };

  const start: ProjectTools['start'] = async (target, { service, signal, waitMs }) => {
    const project = await projectOf(target);
    if (project === null) return { project: null, entries: [], cutOff: false };
    const all = await loadAll({ projectId: project.id, userId: target.userId });
    const chosen =
      service === undefined ? all : all.filter(({ attachment }) => attachment.service === service);
    if (service !== undefined && chosen.length === 0) {
      const attached = [...new Set(all.map(({ attachment }) => attachment.service))];
      throw new ServicesError(
        attached.length === 0
          ? `This project attaches no service, so there is no ${service} to start. The owner attaches services in the project's Credentials tab.`
          : `This project does not attach ${service}. It attaches ${namesOf(attached)}.`,
        'notFound',
      );
    }
    const problems = new Map<number, string>();
    // never rejects: it ends, or goes on in the background when the wait runs out or the call is
    // stopped, and what it finds goes in `problems`
    const work = async (): Promise<void> => {
      const failed = new Set<number>();
      await Promise.all(
        [...new Set(chosen.map(({ attachment }) => attachment.instanceId))].map(async (id) => {
          try {
            await instances.ensureRunning(id);
          } catch (error) {
            failed.add(id);
            const problem = problemOf(error);
            if (problem !== null) {
              for (const { attachment } of chosen) {
                if (attachment.instanceId === id) problems.set(attachment.id, problem);
              }
            }
          }
        }),
      );
      for (const loaded of chosen) {
        const { attachment } = loaded;
        if (failed.has(attachment.instanceId)) continue;
        try {
          await refuseBroken(ctx, [loaded]);
        } catch (error) {
          const problem = problemOf(error);
          if (problem !== null) problems.set(attachment.id, problem);
        }
      }
    };
    const timer = Promise.withResolvers<'cutOff'>();
    const handle = setTimeout(() => {
      timer.resolve('cutOff');
    }, waitMs);
    let cutOff = false;
    try {
      const outcome = await untilAborted(
        signal ?? new AbortController().signal,
        Promise.race([work().then(() => 'done' as const), timer.promise]),
      );
      cutOff = outcome === 'cutOff';
    } finally {
      clearTimeout(handle);
    }
    // read again: the rows as the starts left them
    const fresh = await loadAll({
      projectId: project.id,
      userId: target.userId,
    });
    const wanted = new Set(chosen.map(({ attachment }) => attachment.id));
    const rows = fresh.filter(({ attachment }) => wanted.has(attachment.id));
    return { project, entries: await entriesOf(target, rows, problems), cutOff };
  };

  return { status, start };
};
