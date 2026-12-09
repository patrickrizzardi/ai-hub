import type { SessionStore } from '@anthropic-ai/claude-agent-sdk';
import ServiceAttachment from '../../database/models/ServiceAttachment';
import { LibraryError } from '../library/errors';
import type { ServiceRoute } from '../sandbox/egress';
import { SecretsError } from '../secrets/errors';
import type { RedactionEntry, Redactor } from '../secrets/redact';
import { projectEnvironment } from '../secrets/store';
import { loadRedaction, withLaunchValues } from '../secrets/userRedactor';
import { ServicesError } from '../services/errors';
import { serviceRuntime } from '../services/services';
import { ServiceStartError } from '../services/startError';
import type { ProjectCacheLaunch } from '../sandbox/projectCache';
import { NO_TOOLCHAINS } from '../toolchains/launch';
import type { LaunchToolchains } from '../toolchains/launch';
import { accountForTurn } from '../sessions/account';
import { SERVICE_DETAIL_MAX_LENGTH, TurnError } from './runError';

/*
 * What a turn's agent is given besides its run options, worked out as each turn starts
 * (execute.ts): its account and token, its environment, the services its project attaches, and the
 * transcript store it writes through. A refusal on the way (no account, no token, a secret that
 * will not open, a service that will not start) becomes a TurnError, which the turn shows as
 * written.
 */

// The token goes to the sandbox on a descriptor (confine.ts); env is the agent's whole environment:
// its project's secrets and its services' variables under the hub's own PATH and HOME, which
// neither can replace (the toolchains' variables and PATH folders join it in the sandbox's spawn,
// confine.ts); routes are the services' ports in the sandbox, which only the same TurnServices as
// those variables gives (accessOf); redactor scrubs the agent process's logs; toolchains are what
// the sandbox mounts (toolchains/launch.ts).
export interface TurnAccess {
  token: string;
  env: Record<string, string | undefined>;
  routes: ReadonlyArray<ServiceRoute>;
  redactor: Redactor;
  toolchains: LaunchToolchains;
  projectCache: ProjectCacheLaunch | null;
}

/*
 * The services a turn's agent reaches (services/runtimeEnv.ts projectRuntimeEnv, for the sandbox):
 * the variables, the routes that make the variables' 127.0.0.1 ports answer, and the values the
 * turn's redactor scrubs on top of the user's (each password, and each URL that holds one). The
 * turn holds a lease on every instance from the moment projectRuntimeEnv takes it until release,
 * beaten all the while (services/keeper.ts hold); release is the turn's, from its one `finally`,
 * however it ends, runs once and never throws.
 */
export interface TurnServices {
  env: Record<string, string>;
  routes: ReadonlyArray<ServiceRoute>;
  redaction: ReadonlyArray<RedactionEntry>;
  release: () => void;
}

export const NO_SERVICES: TurnServices = {
  env: {},
  routes: [],
  redaction: [],
  release: () => undefined,
};

// A start that failed, as the run records it: what failed and that the agent did not run, then as
// many of the container's last log lines (scrubbed by the start already) as fit the detail.
const startFailure = (error: ServiceStartError): string => {
  const head = `${error.message}, so the agent did not run.`;
  const intro = ' Its last log lines:';
  const kept: Array<string> = [];
  let length = head.length + intro.length;
  for (const line of error.logLines.toReversed()) {
    const room = SERVICE_DETAIL_MAX_LENGTH - length - 1;
    if (line.length > room) {
      // a newest line too long on its own keeps its end, cut to fit, rather than nothing
      if (kept.length === 0 && room > 0) kept.unshift(line.slice(line.length - room));
      break;
    }
    kept.unshift(line);
    length += 1 + line.length;
  }
  return kept.length === 0 ? head : `${head}${intro}\n${kept.join('\n')}`;
};

/*
 * The project's services for one turn of a session. A project with no attachments takes nothing
 * here (no lease, nothing started, the services module never touched), so its launch is the one it
 * had before services. Otherwise every instance is started and waited for; one that will not start
 * fails the turn with kind `service`, its reason and log lines, and the agent never runs; any other
 * refusal of the services module (a service switched off, a password that will not open) fails it
 * the same way with its own message. `scrub` is the turn's redactor as loaded so far, for a message
 * that could hold one of the user's values. `signal` is the turn's Stop (turnControl.ts): it ends
 * the wait for a start at once, and the abort's reason is thrown for the turn to end as stopped.
 */
export const turnServices = async (
  projectId: number | null,
  sessionId: string,
  { scrub, signal }: { scrub: (text: string) => string; signal: AbortSignal },
): Promise<TurnServices> => {
  if (projectId === null) return NO_SERVICES;
  if ((await ServiceAttachment.count({ where: { projectId } })) === 0) return NO_SERVICES;
  const runtime = await serviceRuntime()
    .projectRuntimeEnv(projectId, { consumer: 'sandbox', sessionId, signal })
    .catch((error: unknown) => {
      // a Stop while the services started: the turn ends as stopped (stopBeforeSpawn.ts)
      if (signal.aborted) throw signal.reason;
      if (error instanceof ServiceStartError) {
        throw new TurnError(scrub(startFailure(error)), { kind: 'service', cause: error });
      }
      if (error instanceof ServicesError) {
        throw new TurnError(
          scrub(
            `A service this project attaches is not available, so the agent did not run: ${error.message}`,
          ),
          { kind: 'service', cause: error },
        );
      }
      throw error;
    });
  return {
    env: runtime.env,
    routes: runtime.routes,
    redaction: runtime.secretsForRedaction,
    release: runtime.release,
  };
};

/*
 * What a turn of a session in `projectId` gets from its project: the typed secrets (turnEnvironment),
 * the services (turnServices), and the redactor the turn scrubs with from here on: the user's
 * values, with the services' own in front when there are any. The caller releases `services`.
 */
export const turnProject = async (
  {
    userId,
    sessionId,
    projectId,
    signal,
  }: { userId: number; sessionId: string; projectId: number | null; signal: AbortSignal },
  user: { redactor: Redactor; entries: ReadonlyArray<RedactionEntry> },
): Promise<{ secrets: Record<string, string>; services: TurnServices; redactor: Redactor }> => {
  const secrets = await turnEnvironment(userId, projectId);
  const services = await turnServices(projectId, sessionId, {
    scrub: user.redactor.text,
    signal,
  });
  return {
    secrets,
    services,
    redactor:
      services.redaction.length === 0
        ? user.redactor
        : withLaunchValues(user.entries, services.redaction),
  };
};

/*
 * What the agent's process is given: the project's secrets and its services' variables, then the
 * hub's own (PATH, HOME) over both; the routes from the same TurnServices as the variables. A
 * variable both define is refused at attach and at a secret's save (docs/services.md), so one here
 * is a bug, and the turn fails rather than let either value win.
 */
export const accessOf = (
  token: string,
  {
    secrets,
    services,
    hub,
    redactor,
    toolchains = NO_TOOLCHAINS,
    projectCache = null,
  }: {
    secrets: Record<string, string>;
    services: TurnServices;
    hub: Record<string, string | undefined>;
    redactor: Redactor;
    toolchains?: LaunchToolchains;
    projectCache?: ProjectCacheLaunch | null;
  },
): TurnAccess => {
  const both = Object.keys(services.env).filter((name) => Object.hasOwn(secrets, name));
  if (both.length > 0) {
    throw new Error(
      `A project secret and a service variable share the names ${both.join(', ')}, which attaching and saving a secret refuse`,
    );
  }
  return {
    token,
    env: { ...secrets, ...services.env, ...hub },
    routes: services.routes,
    redactor,
    toolchains,
    projectCache,
  };
};

// The transcript store a turn's CLI is given: every entry is scrubbed of the user's secret values
// on its way into sessionMessages and on its way back out to a resume (secrets/redact.ts).
export const redactingStore = (store: SessionStore, redactor: Redactor): SessionStore => ({
  ...store,
  append: async (key, entries) =>
    store.append(
      key,
      entries.map((entry) => redactor.value(entry)),
    ),
  load: async (key) => (await store.load(key))?.map((entry) => redactor.value(entry)) ?? null,
});

// The turn's account and its token (sessions/account.ts); a refusal there is shown as written.
export const turnAccount = async (session: {
  userId: number;
  id: string;
}): Promise<{ accountId: number; token: string }> => {
  try {
    return await accountForTurn(session.userId, session.id);
  } catch (error) {
    if (error instanceof LibraryError) {
      throw new TurnError(error.message, { kind: 'unknown', cause: error });
    }
    throw error;
  }
};

// The user's scrubbing set for the turn (secrets/userRedactor.ts). A secret that will not open
// cannot be scrubbed, so the turn is refused with the load's own message, which names the secret
// and says to enter it again, rather than run with output that could carry its value.
export const turnRedaction = async (
  userId: number,
): Promise<Awaited<ReturnType<typeof loadRedaction>>> => {
  try {
    return await loadRedaction(userId);
  } catch (error) {
    if (error instanceof SecretsError) {
      throw new TurnError(error.message, { kind: 'auth', cause: error });
    }
    throw error;
  }
};

// The project's secrets for the agent's environment (secrets/store.ts); a secret that will not open
// refuses the turn with its own message, which names the secret and says to enter it again.
export const turnEnvironment = async (
  userId: number,
  projectId: number | null,
): Promise<Record<string, string>> => {
  if (projectId === null) return {};
  try {
    return await projectEnvironment(userId, projectId);
  } catch (error) {
    if (error instanceof SecretsError) {
      throw new TurnError(error.message, { kind: 'auth', cause: error });
    }
    throw error;
  }
};
