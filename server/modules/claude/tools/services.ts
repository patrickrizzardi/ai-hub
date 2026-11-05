import { tool } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';
import type { ServiceEntry } from '../../services/projectTools';
import { failure, signalOf, toolText } from './contract';
import type { HubOps } from './contract';

/*
 * services_status and services_start: the databases and caches the owner attached to the project
 * this session works in (docs/services.md, "Hub tools"; the work is sessions/hubServices.ts over
 * services/projectTools.ts). Both are scoped to the calling session's project and take no id; the
 * only input is an optional service name that narrows services_start to one of the project's own
 * attachments. Neither answers with a value a launch hands the agent: variables are named, never
 * given, so no password, user, address or URL travels in an answer. Each is granted by attaching it
 * to the agent (shared/validation/Claude.ts attachedHubTools), and every call checks the grant
 * again.
 *
 * The descriptions are everything the calling agent knows about these tools
 * (.claude/rules/tool-descriptions.md): what each does and returns, what it refuses, when its
 * answer arrives, what it cannot do and who can.
 */

// What both tools say about who does what they cannot: the two places the owner manages services.
const OWNER_DOES =
  "The owner does the rest in the app: Settings › Services (start, stop or wipe an instance, switch a service off, choose the versions allowed) and the project's Credentials tab (attach or detach a service, add or remove databases and variables).";

export const SERVICES_STATUS_DESCRIPTION = `Report the databases and caches (Postgres, MySQL, Dragonfly) the owner attached to the project this session works in, and how each is doing. It shows, for each attachment: the service (its catalog name, which services_start takes) and version; the state of its instance (stopped, starting, running, stopping or failed) as the hub last recorded it; for a failed instance, why, with the container's last log lines; the databases it holds for you (a session-scoped attachment gives this session its own copies, whose names end in _s and twelve hex characters); the names of the environment variables that carry its address and login, each with the kind of value it holds (host, port, user, password, database or url); the notes a client library needs; why the attachment's user or databases could not be made, when they could not, and which kind that is (password: only the owner can cure it, by removing the attachment, which drops its databases, and attaching again; provision: services_start tries again, and so does the start of your next step); how many of this project's sessions hold the instance, and whether your own step does. It never shows a variable's value, a password or a connection URL: read the values from your own environment, where your commands find them. It reads only this session's project, and takes no project or service id. A session with no project, or a project with no attached service, is told so; the owner attaches services in the project's Credentials tab. Read-only: it changes nothing and answers at once, without asking the container. A state of running is the hub's last record, so an instance whose container died since still reads running: when connections are refused, call services_start, which checks the container itself. The variables and ports are given to a step when it begins, so a service attached after your step began has none in this step and is yours from the next one. ${OWNER_DOES}`;

export const SERVICES_START_DESCRIPTION = `Make sure the services attached to the project this session works in are running: a stopped or failed instance is started, and a running one is checked, so its container is up. Use it when services_status shows an instance stopped or failed, or when connections to a service are refused. It uses the same start the hub runs before each of your steps, so it is safe to call twice: a running instance whose container is up answers at once and nothing changes; an image the hub's host lacks is pulled first, which can take minutes the first time; a container that restarted without the hub gets its users and databases made again; and an attachment whose user or databases could not be made is tried once more. It waits for the outcome and answers when every instance is running, or has failed (the answer gives the reason and the container's last log lines, with passwords removed, and the instance stays failed until a later call starts it again), or when the hub's limit on one tool call is about to end, at which point an instance still starting is listed as starting and goes on starting without you: call services_status, or this tool again, to see it finish. Stopping your step (the owner's Stop) ends the wait and refuses the call; a start already under way goes on. It starts only this session's project's attachments, takes no id, and needs no approval. A service the owner has switched off, or a version no longer allowed, is refused with the reason. It cannot stop or restart a running instance, wipe an instance's data, attach or detach a service, or change any setting. ${OWNER_DOES} It does not add variables to your running step: they are given when a step begins, so a service attached after your step began is started here and its variables arrive with your next step.`;

const statusInput = {};

const startInput = {
  service: z
    .string()
    .min(1)
    .max(32)
    .optional()
    .describe(
      "A service's catalog name as services_status shows it (postgres, mysql or dragonfly), to start only that service's attachments in this project, every version of it; left out, every attachment of the project. A name the project does not attach is refused, and the refusal lists the names it does",
    ),
};

const variableText = ({ name, carries, database }: ServiceEntry['variables'][number]): string =>
  `${name} (${carries}${database === null ? '' : ` ${database}`})`;

const nameOf = (entry: ServiceEntry): string => `${entry.label} ${entry.version}`;

const failureNote = ({ attachmentFailure }: ServiceEntry): Array<string> => {
  if (attachmentFailure === null) return [];
  const cure =
    attachmentFailure.kind === 'password'
      ? 'Trying again will not help: only the owner can cure it, by removing the attachment (which drops its databases and their data) and attaching it again.'
      : 'services_start tries again, and so does the start of your next step.';
  return [`  Its user or databases could not be made: ${attachmentFailure.cause} ${cure}`];
};

const holdText = ({ sessionsHolding, heldByThisSession }: ServiceEntry): string => {
  if (sessionsHolding === 0) {
    return 'no session of this project holds it now. Your running step was given no variables for it: they come with your next step';
  }
  const count = `${sessionsHolding} session${sessionsHolding === 1 ? '' : 's'} of this project ${sessionsHolding === 1 ? 'holds' : 'hold'} it`;
  return heldByThisSession
    ? `${count}, yours included`
    : `${count}, yours not. Your running step was given no variables for it: they come with your next step`;
};

const statusEntry = (entry: ServiceEntry): string =>
  [
    `${nameOf(entry)} (service ${entry.service}${entry.scope === 'session' ? ', a copy for each session' : ''})`,
    `  State: ${entry.state}${entry.state === 'running' ? ' (as last recorded)' : ''}.`,
    ...(entry.startFailure === null
      ? []
      : [`  Last start failed:\n${entry.startFailure.replaceAll(/^/gm, '    ')}`]),
    `  Databases: ${entry.databases.length === 0 ? 'none (this service has no databases)' : entry.databases.join(', ')}.`,
    `  Variables, by name only; their values are in your environment: ${entry.variables.map(variableText).join(', ')}.`,
    ...entry.notes.map((note) => `  Note: ${note}`),
    ...failureNote(entry),
    `  Held: ${holdText(entry)}.`,
    ...(entry.state === 'running'
      ? []
      : [`  To start it: services_start with service "${entry.service}".`]),
  ].join('\n');

export const statusText = (services: Awaited<ReturnType<HubOps['services']['status']>>): string => {
  const { project, entries } = services;
  if (project === null) {
    return "This session has no project, so no services are attached to it. Services belong to a project: the owner attaches them in the project's Credentials tab, and a session working in that project gets them.";
  }
  if (entries.length === 0) {
    return `Project ${project.name} has no service attached. The owner attaches a database or cache in the project's Credentials tab; a step that begins after that is given its variables.`;
  }
  return [
    `Services of project ${project.name}, the project of this session:`,
    ...entries.map(statusEntry),
    'services_start starts any that is stopped or failed and checks that a running one is up.',
  ].join('\n\n');
};

const startEntry = (entry: ServiceEntry): string => {
  const name = nameOf(entry);
  const lines: Array<string> = [];
  if (entry.state === 'running' && entry.problem === null) {
    lines.push(`${name}: running.`);
  } else if (entry.state === 'starting' || entry.state === 'stopping') {
    lines.push(
      `${name}: still ${entry.state === 'starting' ? 'starting' : 'stopping'}. The hub goes on without you; call services_status or services_start again to see the outcome.`,
    );
  } else if (entry.startFailure === null) {
    lines.push(`${name}: ${entry.state}.`);
  } else {
    lines.push(
      `${name}: did not start. The reason and the container's last log lines, passwords removed:\n${entry.startFailure.replaceAll(/^/gm, '  ')}`,
    );
  }
  if (entry.problem !== null) lines.push(`  ${entry.problem}`);
  return [...lines, ...failureNote(entry)].join('\n');
};

export const startText = (result: Awaited<ReturnType<HubOps['services']['start']>>): string => {
  const { project, entries, cutOff } = result;
  if (project === null) {
    return "This session has no project, so there is nothing to start. Services belong to a project: the owner attaches them in the project's Credentials tab.";
  }
  if (entries.length === 0) {
    return `Project ${project.name} has no service attached, so there is nothing to start. The owner attaches a database or cache in the project's Credentials tab.`;
  }
  const settled = entries.every((entry) => entry.state === 'running' && entry.problem === null);
  return [
    ...entries.map(startEntry),
    ...(cutOff ? ["The hub's wait for one tool call ended with a start still going on."] : []),
    ...(settled
      ? []
      : ['If it keeps failing, the owner can look at the instance in Settings › Services.']),
  ].join('\n\n');
};

// A start that left something not running is an error to the CLI: the agent has to act on it.
const startFailed = ({ entries }: Awaited<ReturnType<HubOps['services']['start']>>): boolean =>
  entries.some((entry) => entry.state === 'failed' || entry.problem !== null);

export const servicesStatusTool = (ops: HubOps): ReturnType<typeof tool<typeof statusInput>> =>
  tool(
    'services_status',
    SERVICES_STATUS_DESCRIPTION,
    statusInput,
    async () => {
      try {
        return toolText(statusText(await ops.services.status()));
      } catch (error) {
        return failure('Services status refused', error);
      }
    },
    { annotations: { readOnlyHint: true } },
  );

export const servicesStartTool = (ops: HubOps): ReturnType<typeof tool<typeof startInput>> =>
  tool('services_start', SERVICES_START_DESCRIPTION, startInput, async ({ service }, extra) => {
    try {
      const result = await ops.services.start({ service, signal: signalOf(extra) });
      return toolText(startText(result), startFailed(result));
    } catch (error) {
      return failure('Services not started', error);
    }
  });
