import Project from '../../database/models/Project';
import type {
  AttachmentFailureKind,
  AttachmentScope,
  EnvValueKind,
} from '../../../shared/validation/ServiceAttachment';
import type { ServiceInstanceView } from '../../../shared/validation/Services';
import { loadRedactor } from '../secrets/userRedactor';
import type { Attachments, Loaded } from './attachments';
import { cureOf, refuseBroken } from './attachmentProvision';
import { loadAll } from './attachmentRows';
import { viewsOf } from './attachmentViews';
import { untilAborted } from './containers';
import { DaemonError } from './daemon';
import { namesOf, ServicesError } from './errors';
import { realClock } from './keeper';
import type { Clock } from './keeper';
import { databasesFor } from './runtimeEnv';

/*
 * What the hub tools services_status and services_start (claude/tools/services.ts,
 * sessions/hubServices.ts) read and do, for one session's project (docs/services.md, "Hub tools").
 * The caller hands in the user, the project and the session, all fixed by the hub; every row is
 * loaded for that project and that user together, so nothing of another project or another user
 * is reachable from here, whatever an agent passes as `service`.
 *
 * What is returned holds no value a launch hands the agent: the variables are names with the kind
 * of value each carries, never the value. The few free-text fields (an instance's failure with the
 * container's last log lines, an attachment's failure, a refusal) were scrubbed of the instance's
 * admin password and the project user's when they were stored, and every one is scrubbed again
 * here (scrubberFor): with the user's whole redactor (the sealed service passwords among the
 * values it holds), then of the services host, the published ports of the project's instances, any
 * IPv4 address, every `hub_p<number>` user name (the project's own, and another project's), and,
 * on a shared server, every other project's database names. What is NOT scrubbed: whatever else a
 * service prints about itself in its log lines (its admin user's name, its container's own port
 * and hostname).
 *
 * Starting goes through the one door, Instances.ensureRunning, the call a launch makes for each
 * instance (runtimeEnv.ts projectRuntimeEnv), and takes no lease: the running step already holds a
 * beaten lease on every instance its project attached when it began (keeper.ts hold, released by
 * the turn), which this call neither adds to nor drops. A service attached after the step began is
 * started and left with no lease, as the Start button leaves it: its idle timer starts when it is
 * up. Each instance is started and then, on its own, each attachment of it whose user or databases
 * could not be made is tried once more (attachmentProvision.ts refuseBroken), as a launch does,
 * since a running instance's start hooks do not run again: one instance's retry waits for its own
 * start only, never for another's image pull.
 *
 * A start that failed is not tried again by a tool for a short cooldown (COOLDOWN_MS): a looping
 * agent otherwise keeps a crash-looping instance's lock busy. The cooldown is per instance and
 * guards only this tool; the owner's Start button and a launch never read it.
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
  // why its user or databases could not be made, and what can be done (attachmentProvision.ts
  // cureOf, for an agent); the one place an answer says either
  attachmentFailure: { cause: string; kind: AttachmentFailureKind; cure: string } | null;
  // this project's sessions that hold the instance now, and whether this session is one of them
  sessionsHolding: number;
  heldByThisSession: boolean;
  // set by a start: why the instance could not be started or checked when its own failure does not
  // say (a service switched off, a version no longer allowed, a daemon that did not answer, a
  // cooldown after a failed start)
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
  // the attachments this call set out to start that the owner removed while it ran, as "Postgres 18"
  removed: Array<string>;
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

export interface ProjectToolsOptions {
  // reads the cooldown's time; the real clock unless a test moves its own
  clock?: Pick<Clock, 'now'>;
}

const GENERIC_PROBLEM = 'The hub could not start it. Try again later.';

// The services daemon's own line names its routes and containers; the agent is told only that it
// did not do what was asked, and the line stays in the log.
const DAEMON_PROBLEM = 'The services daemon did not answer, or refused the call. Try again later.';

// How long a tool leaves an instance alone after a start of it failed (the answer says "a short
// cooldown" and how many seconds remain).
export const COOLDOWN_MS = 15_000;

const ANOTHER_PROJECT = '[another project]';

const escaped = (text: string): string => text.replaceAll(/[$()*+.?[\\\]^{|}]/g, String.raw`\$&`);

interface Scrubbed {
  host: string;
  // the published ports of the instances this answer is about
  ports: ReadonlyArray<number>;
  projectId: number;
  // other projects' users and database names on the shared servers this answer is about
  others: ReadonlyArray<string>;
}

/*
 * The scrub of an answer's free text (see the header): the user's redactor first, then the names
 * `others` hold (another project's database names and users on a shared server), longest first,
 * whole words only (a name followed by `_` and more, a scratch database or a session copy, is
 * caught; one inside a longer name is not), then user names `hub_p<id>` and `hub_p<id>_d<n>`
 * (this project's own, any other as another project's), IPv4 addresses, the services host and this project's instances'
 * published ports.
 */
const scrubberFor = (
  redact: (text: string) => string,
  { host, ports, projectId, others }: Scrubbed,
): ((text: string) => string) => {
  const names = [...new Set(others)].toSorted((a, b) => b.length - a.length);
  const named =
    names.length === 0
      ? null
      : new RegExp(`(?<![A-Za-z0-9_])(?:${names.map(escaped).join('|')})(?![A-Za-z0-9])`, 'g');
  const hosted = new RegExp(escaped(host), 'gi');
  const ported = ports.length === 0 ? null : new RegExp(`\\b(?:${ports.join('|')})\\b`, 'g');
  return (text) => {
    let out = redact(text);
    if (named !== null) out = out.replaceAll(named, ANOTHER_PROJECT);
    // a project's users: its attachment's own, `hub_p<id>`, and each database's, `hub_p<id>_d<n>`
    out = out.replaceAll(
      /(?<![A-Za-z0-9_])hub_p(\d+)(?:_d\d+)?(?![A-Za-z0-9_])/g,
      (_whole, id: string) =>
        Number(id) === projectId ? "[this project's user]" : ANOTHER_PROJECT,
    );
    out = out.replaceAll(/\b(?:\d{1,3}\.){3}\d{1,3}\b(?::\d+)?/g, '[address]');
    out = out.replaceAll(hosted, '[services host]');
    return ported === null ? out : out.replaceAll(ported, '[port]');
  };
};

/*
 * What a failed start of an instance left, kept for COOLDOWN_MS: when it ends, and the refusal it
 * gave when the instance's own failure does not say. `leftFailed` is true when the start ran and
 * left the instance failed: one the owner has started since is running, and the cooldown, which
 * guards a failing instance's lock, is dropped. Any other failure (an attachment that failed
 * again, a daemon that did not answer) leaves the instance's row as it was, so nothing says it
 * has been cured.
 */
interface Cooldown {
  until: number;
  problem: string | null;
  leftFailed: boolean;
}

export const createProjectTools = (
  attachments: Attachments,
  { clock = realClock }: ProjectToolsOptions = {},
): ProjectTools => {
  const { ctx } = attachments;
  const { instances } = ctx;
  const cooldowns = new Map<number, Cooldown>();

  const projectOf = async (target: Target): Promise<ProjectServices['project']> => {
    if (target.projectId === null) return null;
    const found = await Project.findOne({
      where: { id: target.projectId, userId: target.userId },
      attributes: ['id', 'name'],
    });
    return found === null ? null : { id: found.id, name: found.name };
  };

  // Other projects' users and database names on the shared servers these rows attach, for scrubbing.
  const othersOn = async (
    projectId: number,
    rows: ReadonlyArray<Loaded>,
  ): Promise<Array<string>> => {
    const shared = [
      ...new Set(
        rows
          .filter(
            ({ attachment }) =>
              ctx.registry.find(attachment.service)?.isolation === 'shared-instance',
          )
          .map(({ attachment }) => attachment.instanceId),
      ),
    ];
    if (shared.length === 0) return [];
    const own = new Set(rows.flatMap(({ databases }) => databases.map(({ name }) => name)));
    return (await loadAll({ instanceId: shared }))
      .filter(({ attachment }) => attachment.projectId !== projectId)
      .flatMap(({ attachment, databases }) => [
        attachment.dbUser,
        ...databases.map(({ dbUser }) => dbUser),
        ...databases.map(({ name }) => name).filter((name) => !own.has(name)),
      ]);
  };

  const entriesOf = async (
    { userId, sessionId }: Target,
    project: { id: number },
    rows: ReadonlyArray<Loaded>,
    problems: ReadonlyMap<number, string>,
  ): Promise<Array<ServiceEntry>> => {
    if (rows.length === 0) return [];
    const [views, redactor, others] = await Promise.all([
      viewsOf(ctx, rows),
      loadRedactor(userId),
      othersOn(project.id, rows),
    ]);
    const scrub = scrubberFor(redactor.text, {
      host: instances.host,
      ports: views.map(({ instance }) => instance.port),
      projectId: project.id,
      others,
    });
    return views.map((view) => {
      const loaded = rows.find(({ attachment }) => attachment.id === view.id);
      if (loaded === undefined) throw new Error(`Attachment ${view.id} has no rows`);
      // the names this session reaches (names.ts sessionDatabase for a session-scoped attachment)
      const names = databasesFor(loaded, sessionId);
      const reached = new Map(
        loaded.databases.map(({ id, name }) => [name, names.get(id) ?? name]),
      );
      const named = (name: string): string => reached.get(name) ?? name;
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
            : {
                cause: scrub(view.failure),
                kind: view.failureKind,
                cure: cureOf(ctx.registry.get(view.service), view.failureKind, 'agent'),
              },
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
    return { project, entries: await entriesOf(target, project, rows, new Map()) };
  };

  // What stopped a start, when the instance's own failure does not say: a refusal of the services
  // module is written for the user; a failed start is on the instance row, with the container's log
  // lines, and a failed retry is on the attachment, so neither is said twice; anything else is
  // logged and answered with a fixed text.
  const problemOf = (error: unknown): string | null => {
    if (error instanceof DaemonError || !(error instanceof ServicesError)) {
      console.error('A services_start call could not start an instance', error);
      return error instanceof DaemonError ? DAEMON_PROBLEM : GENERIC_PROBLEM;
    }
    return error.code === 'startFailed' || error.code === 'attachmentBroken' ? null : error.message;
  };

  // A failure worth a cooldown: the start or the retry really ran and failed, or the daemon did not
  // answer. A plain refusal (a service switched off) costs nothing to repeat and is cured by the
  // owner at once, so the next call must see it.
  const coolsDown = (error: unknown): boolean =>
    error instanceof DaemonError ||
    !(error instanceof ServicesError) ||
    error.code === 'startFailed' ||
    error.code === 'attachmentBroken';

  // The cooldown still in force on an instance, or null; one that has run out, or whose instance
  // is running by now (the owner started it), is dropped.
  const coolingOf = async (id: number): Promise<Cooldown | null> => {
    const last = cooldowns.get(id);
    if (last === undefined) return null;
    if (clock.now() >= last.until) {
      cooldowns.delete(id);
      return null;
    }
    if (last.leftFailed && (await instances.find(id)).state === 'running') {
      cooldowns.delete(id);
      return null;
    }
    return last;
  };

  const start: ProjectTools['start'] = async (target, { service, signal, waitMs }) => {
    const project = await projectOf(target);
    if (project === null) return { project: null, entries: [], cutOff: false, removed: [] };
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
    const onInstance = (id: number): Array<Loaded> =>
      chosen.filter(({ attachment }) => attachment.instanceId === id);
    const said = (loaded: Loaded, problem: string | null): void => {
      if (problem !== null) problems.set(loaded.attachment.id, problem);
    };

    // One instance, on its own: its start, then each of its broken attachments' retry, so a retry
    // waits for its own instance's start and no other's. Never rejects.
    const attempt = async (id: number): Promise<void> => {
      const failed = (error: unknown, at: ReadonlyArray<Loaded>): void => {
        const problem = problemOf(error);
        for (const loaded of at) said(loaded, problem);
        if (coolsDown(error)) {
          cooldowns.set(id, {
            until: clock.now() + COOLDOWN_MS,
            problem,
            leftFailed: error instanceof ServicesError && error.code === 'startFailed',
          });
        }
      };
      try {
        const cooling = await coolingOf(id);
        if (cooling !== null) {
          const seconds = Math.ceil((cooling.until - clock.now()) / 1000);
          const cooldown = `The last try failed, and after a failed try the hub leaves the instance alone for a short cooldown: ${seconds} more second${seconds === 1 ? '' : 's'}. Ask again then.`;
          for (const loaded of onInstance(id)) {
            said(loaded, cooling.problem === null ? cooldown : `${cooling.problem} ${cooldown}`);
          }
          return;
        }
        try {
          await instances.ensureRunning(id);
        } catch (error) {
          failed(error, onInstance(id));
          return;
        }
        let retried = true;
        for (const loaded of onInstance(id)) {
          try {
            await refuseBroken(ctx, [loaded]);
          } catch (error) {
            retried = false;
            failed(error, [loaded]);
          }
        }
        if (retried) cooldowns.delete(id);
      } catch (error) {
        failed(error, onInstance(id));
      }
    };
    // never rejects: it ends, or goes on in the background when the wait runs out or the call is
    // stopped, and what it finds goes in `problems`
    const work = async (): Promise<void> => {
      await Promise.all(
        [...new Set(chosen.map(({ attachment }) => attachment.instanceId))].map(attempt),
      );
    };
    const stop = signal ?? new AbortController().signal;
    // a Stop that already fired starts nothing
    stop.throwIfAborted();
    const timer = Promise.withResolvers<'cutOff'>();
    const handle = setTimeout(() => {
      timer.resolve('cutOff');
    }, waitMs);
    let cutOff = false;
    try {
      const outcome = await untilAborted(
        stop,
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
    const kept = new Set(rows.map(({ attachment }) => attachment.id));
    const removed = chosen
      .filter(({ attachment }) => !kept.has(attachment.id))
      .map(
        ({ attachment }) =>
          `${ctx.registry.find(attachment.service)?.label ?? attachment.service} ${attachment.version}`,
      );
    return { project, entries: await entriesOf(target, project, rows, problems), cutOff, removed };
  };

  return { status, start };
};
