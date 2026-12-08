import { tool } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';
import { namesOf } from '../../services/errors';
import { SESSION_TAG_LENGTH } from '../../services/names';
import type { ServiceEntry } from '../../services/projectTools';
import { registry } from '../../services/registry';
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

// The catalog's labels (Postgres, MySQL, Dragonfly) and names, from the registry, so a fourth
// service is in them with no edit here.
const LABELS = namesOf(registry.list().map(({ label }) => label));
const NAMES = namesOf(registry.list().map(({ name }) => name));

export const SERVICES_STATUS_DESCRIPTION = `Reads the databases and caches (${LABELS}) attached to this session's project. Read-only: it answers at once from the hub's last record, without asking the container. Each attachment shows:
- the service (its catalog name, which services_start takes) and version;
- the instance's state (stopped, starting, running, stopping, failed), and for a failed one the cause and the container's last log lines;
- its databases (a session-scoped attachment gives this session its own copies, whose names end in _s and ${SESSION_TAG_LENGTH} hex characters);
- the names and kinds (host, port, user, password, database, url, adminUser, adminPassword) of the environment variables that carry its address and login, never their values: read those from your environment;
- the notes a client library needs;
- when its user or databases could not be made, why: a password failure only the owner can cure, by removing the attachment and attaching it again; a provision failure services_start and your next step retry;
- how many of the project's sessions hold the instance, and whether yours does.

Passwords, addresses and user names are removed from the text. adminUser and adminPassword are the superuser of the project's own instance (Postgres's postgres, MySQL's root, Dragonfly's default user); the hub signs in as it, so changing that password breaks the attachment until the owner wipes the instance, which deletes its data.

A running state is the last record: a container that died since still reads running, and services_start checks it. Variables are given to a step when it begins, so a service attached after your step began has none until your next step. A session with no project, or a project with no attached service, is told so.`;

export const SERVICES_START_DESCRIPTION = `Starts the stopped or failed instances of the services attached to this session's project, checks that a running one is up, and waits for the outcome. It is the start the hub runs before each of your steps, so calling it twice is safe: an instance that is up is left as it is; an image the services daemon lacks is pulled first (minutes the first time); a container that restarted without the hub, and any user or database that is missing, is made again, so one that could not be made is retried.

It answers when every instance is running or has failed (the answer gives the reason and the container's last log lines, passwords, addresses and user names removed; the instance stays failed until a later call starts it again), or when the hub's limit on one tool call nears: an instance still starting is then listed as starting and goes on without you, so call services_status or this tool again. A database still starting after a minute is waited for up to ten minutes before the start counts as failed, which can outlast the call. The answer is an error when any instance is not running or an attachment is not usable.

After a failed start a short cooldown follows: a call during it answers with the last failure and the seconds left, and tries nothing. An instance the owner stopped or wiped during the call reads stopped, not failed, with no cooldown; call again to start it. Stopping your step ends the wait and refuses the call; a start already under way goes on. A service the owner switched off, or a version no longer allowed, is refused with the reason. Variables are given when a step begins: a service attached after your step began is started here and its variables arrive with your next step.

It cannot stop or restart a running instance, wipe data, attach or detach a service or change a setting: the owner does those.`;

const statusInput = {};

const startInput = {
  service: z
    .string()
    .min(1)
    .max(32)
    .optional()
    .describe(
      `A service's catalog name as services_status shows it (${NAMES}): starts only that service's attachments, every version of it. Left out: every attachment of the project. Empty, null, or a name the project does not attach is refused, and the refusal lists the names it does attach`,
    ),
};

const variableText = ({ name, carries, database }: ServiceEntry['variables'][number]): string =>
  `${name} (${carries}${database === null ? '' : ` ${database}`})`;

const nameOf = (entry: ServiceEntry): string => `${entry.label} ${entry.version}`;

// Why the attachment's user or databases could not be made and what can be done: the one place an
// answer says either (projectTools.ts takes the cure from attachmentProvision.ts cureOf).
const failureNote = ({ attachmentFailure }: ServiceEntry): Array<string> =>
  attachmentFailure === null
    ? []
    : [
        `  Its user or databases could not be made: ${attachmentFailure.cause} ${attachmentFailure.cure}`,
      ];

// A lease is the hub's record that a running step holds an instance; a step that began before the
// service was attached never had its variables, whatever it holds now.
const NO_VARIABLES =
  'If the service was attached after your step began, your step has no variables for it: they come with your next step';

const holdText = ({ sessionsHolding, heldByThisSession }: ServiceEntry): string => {
  if (sessionsHolding === 0) return `no session of this project holds it now. ${NO_VARIABLES}`;
  const count = `${sessionsHolding} session${sessionsHolding === 1 ? '' : 's'} of this project ${sessionsHolding === 1 ? 'holds' : 'hold'} it`;
  return heldByThisSession ? `${count}, yours included` : `${count}, yours not. ${NO_VARIABLES}`;
};

const statusEntry = (entry: ServiceEntry): string =>
  [
    `${nameOf(entry)} (service ${entry.service}${entry.scope === 'session' ? ', a copy for each session' : ''})`,
    `  State: ${entry.state}${entry.state === 'running' ? ' (as last recorded)' : ''}.`,
    ...(entry.startFailure === null
      ? []
      : [`  Last start failed:\n${entry.startFailure.replaceAll(/^/gm, '    ')}`]),
    `  Databases: ${entry.databases.length === 0 ? 'none (this service has no databases)' : entry.databases.join(', ')}.`,
    entry.variables.length === 0
      ? '  Variables: none (this attachment gives your environment none).'
      : `  Variables, by name only; their values are in your environment: ${entry.variables.map(variableText).join(', ')}.`,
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

// The first line of an entry's answer to a start: what became of the instance. Never "running."
// for an instance that could not be checked, or whose attachment is not usable.
const startHeadline = (entry: ServiceEntry): string => {
  const name = nameOf(entry);
  if (entry.state === 'failed') {
    return entry.startFailure === null
      ? `${name}: failed.`
      : `${name}: did not start. The reason and the container's last log lines, passwords removed:\n${entry.startFailure.replaceAll(/^/gm, '  ')}`;
  }
  if (entry.problem !== null) {
    return `${name}: ${entry.state === 'running' ? 'could not be checked' : 'could not be started'}.`;
  }
  if (entry.state === 'starting' || entry.state === 'stopping') {
    return `${name}: still ${entry.state === 'starting' ? 'starting' : 'stopping'}. The hub goes on without you; call services_status or services_start again to see the outcome.`;
  }
  if (entry.state === 'stopped') {
    return `${name}: stopped. It was stopped while this call ran (the owner's Stop, or the idle timer); call services_start again to start it.`;
  }
  return entry.attachmentFailure === null
    ? `${name}: running.`
    : `${name}: running, but its attachment is not usable.`;
};

const startEntry = (entry: ServiceEntry): string =>
  [
    startHeadline(entry),
    ...(entry.problem === null ? [] : [`  ${entry.problem}`]),
    ...failureNote(entry),
  ].join('\n');

export const startText = (result: Awaited<ReturnType<HubOps['services']['start']>>): string => {
  const { project, entries, cutOff, removed } = result;
  if (project === null) {
    return "This session has no project, so there is nothing to start. Services belong to a project: the owner attaches them in the project's Credentials tab.";
  }
  const gone =
    removed.length === 0
      ? []
      : [
          `${namesOf(removed)} ${removed.length === 1 ? 'was' : 'were'} removed by the owner while this call ran, so ${entries.length === 0 ? 'there is nothing left to start' : 'it is not listed'}.`,
        ];
  if (entries.length === 0) {
    return gone.length > 0
      ? gone.join('\n\n')
      : `Project ${project.name} has no service attached, so there is nothing to start. The owner attaches a database or cache in the project's Credentials tab.`;
  }
  const settled = entries.every(
    (entry) =>
      entry.state === 'running' && entry.problem === null && entry.attachmentFailure === null,
  );
  return [
    ...entries.map(startEntry),
    ...gone,
    ...(cutOff ? ["The hub's wait for one tool call ended with a start still going on."] : []),
    ...(settled
      ? []
      : ['If it keeps failing, the owner can look at the instance in Settings › Services.']),
  ].join('\n\n');
};

// A start that left something not running, or an attachment not usable, is an error to the CLI: the
// agent has to act on it. A start still going when the wait ran out is not.
const startFailed = ({
  entries,
  cutOff,
}: Awaited<ReturnType<HubOps['services']['start']>>): boolean =>
  entries.some(
    (entry) =>
      entry.problem !== null ||
      entry.attachmentFailure !== null ||
      !(entry.state === 'running' || (entry.state === 'starting' && cutOff)),
  );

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
