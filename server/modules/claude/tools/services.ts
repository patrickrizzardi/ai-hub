import { tool } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';
import { namesOf, REMOVAL_EFFECT_OF_ANY } from '../../services/errors';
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

// What both tools say about who does what they cannot: the two places the owner manages services.
const OWNER_DOES =
  "The owner does the rest in the app: Settings › Services (start, stop or wipe an instance, switch a service off, choose the versions allowed) and the project's Credentials tab (attach or detach a service, add or remove databases and variables).";

// The catalog's labels (Postgres, MySQL, Dragonfly) and names, from the registry, so a fourth
// service is in them with no edit here, and what removing an attachment deletes.
const LABELS = namesOf(registry.list().map(({ label }) => label));
const NAMES = namesOf(registry.list().map(({ name }) => name));
const REMOVAL = `${REMOVAL_EFFECT_OF_ANY.charAt(0).toUpperCase()}${REMOVAL_EFFECT_OF_ANY.slice(1)}`;

// What the admin variables are, and the one thing an agent must not do with them.
const ADMIN =
  "Each attachment runs on an instance of this project's own, which no other project shares, and its adminUser and adminPassword variables carry that instance's superuser (Postgres's postgres, MySQL's root, Dragonfly's default user): use them where a test needs privileged work, such as creating a user, granting it rights and checking what it can reach. Do not change or remove the admin user's password: the hub signs in as it to make the project's users and databases, so a changed one leaves the attachment broken until the owner wipes the instance, which deletes its data.";

export const SERVICES_STATUS_DESCRIPTION = `Report the databases and caches (${LABELS}) the owner attached to the project this session works in, and how each is doing. It shows, for each attachment: the service (its catalog name, which services_start takes) and version; the state of its instance (stopped, starting, running, stopping or failed) as the hub last recorded it; for a failed instance, why, with the container's last log lines; the databases it holds for you (a session-scoped attachment gives this session its own copies, whose names end in _s and ${SESSION_TAG_LENGTH} hex characters); the names of the environment variables that carry its address and login, each with the kind of value it holds (host, port, user, password, database, url, adminUser or adminPassword); the notes a client library needs; why the attachment's user or databases could not be made, when they could not, and which kind that is (password: trying again will not help, and only the owner can cure it, by removing the attachment and attaching it again; provision: services_start tries again, and so does the start of your next step); how many of this project's sessions hold the instance, and whether your own step does. It never shows a variable's value, a password or a connection URL, and its free text has passwords, addresses and user names taken out: read the values from your own environment, where your commands find them. ${ADMIN} It reads only this session's project, and takes no project or service id. A session with no project, or a project with no attached service, is told so; the owner attaches services in the project's Credentials tab. Read-only: it changes nothing and answers at once, without asking the container. A state of running is the hub's last record, so an instance whose container died since still reads running: when connections are refused, call services_start, which checks the container itself. The variables and ports are given to a step when it begins, so a service attached after your step began has none in this step and is yours from the next one. ${OWNER_DOES} ${REMOVAL}.`;

export const SERVICES_START_DESCRIPTION = `Make sure the services attached to the project this session works in are running: a stopped or failed instance is started, and a running one is checked, so its container is up. Use it when services_status shows an instance stopped or failed, or when connections to a service are refused. It uses the same start the hub runs before each of your steps, so it is safe to call twice: a running instance whose container is up answers at once and nothing changes; an image the services daemon lacks is pulled first, which can take minutes the first time; a database still starting after a minute (Postgres replaying its log after a crash can take several) is waited for up to ten minutes before the start counts as failed, so such a start can outlast the wait below; a container that restarted without the hub gets its users and databases made again; and each attachment's users and databases are made again where they are missing, so one that could not be made is tried once more. It waits for the outcome and answers when every instance is running, or has failed (the answer gives the reason and the container's last log lines, with passwords, addresses and user names removed, and the instance stays failed until a later call starts it again), or when the hub's limit on one tool call is about to end, at which point an instance still starting is listed as starting and goes on starting without you: call services_status, or this tool again, to see it finish. The answer is an error when any instance is not running or an attachment is not usable. After a start fails, a short cooldown follows: a call during it answers with the last failure and the seconds that remain, and tries nothing. A start the owner ended by stopping the instance (or wiping it) is not a failure: the call says it was stopped while it was starting, no cooldown follows, and calling again starts it again. Stopping your step (the owner's Stop) ends the wait and refuses the call; a start already under way goes on. It starts only this session's project's attachments, takes no id, and needs no approval. To start a service the owner has switched off, or a version no longer allowed, is refused with the reason; an instance that is already up is left as it is. It cannot stop or restart a running instance, wipe an instance's data, attach or detach a service, or change any setting. ${OWNER_DOES} ${REMOVAL}. It does not add variables to your running step: they are given when a step begins, so a service attached after your step began is started here and its variables arrive with your next step.`;

const statusInput = {};

const startInput = {
  service: z
    .string()
    .min(1)
    .max(32)
    .optional()
    .describe(
      `A service's catalog name as services_status shows it (${NAMES}), to start only that service's attachments in this project, every version of it; left out, every attachment of the project. At most 32 characters; an empty string, null and a name the project does not attach are refused, and the refusal lists the names the project does attach`,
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
