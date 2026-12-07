import Server from '../../database/models/Server';
import { SSH_DEFAULT_TIMEOUT_SECONDS, SSH_STREAM_MAX_BYTES } from '../hostAccess/sshLimits';
import { beginCommand, failCommand, finishCommand } from '../hostAccess/audit';
import { startLiveOutput } from '../hostAccess/liveOutput';
import { markJobStarted, markJobStarting, newJobId } from '../hostAccess/detachedJob';
import { vetServerAddress } from '../hostAccess/serverAddress';
import { serverConnector } from '../hostAccess/serverConnector';
import { markHostKeyChanged } from '../hostAccess/serverHostKey';
import { ServersError } from '../hostAccess/serversErrors';
import { usableTarget } from '../hostAccess/servers';
import { planProbe } from '../hostAccess/probes';
import { effectiveAccess } from '../hostAccess/sshAccess';
import { quoteArgv } from '../hostAccess/shellQuote';
import { sshEnabledFor } from '../hostAccess/sshSwitch';
import type { ServerCommand, ServerTarget, TransportError } from '../hostAccess/transport';
import { HubToolError } from '../claude/tools/contract';
import type { HubCaller, HubOps, SshAnswer } from '../claude/tools/contract';
import type { HubToolLimits } from '../claude/tools/settings';
import { loadRedactor } from '../secrets/userRedactor';

/*
 * The hub operations behind the ssh tool (claude/tools/ssh.ts) and the ssh_probe tool
 * (claude/tools/sshProbe.ts; ssh_fetch's is hubSshFetch.ts, which shares the checks below), bound to the calling session, its user and its agent. Nothing about which user, agent or session is the model's to name, and every
 * call checks everything again, so a revoke, a time that ran out or the switch turned off stops the
 * next call at once. In this order, each refusal naming its reason and running nothing:
 *  1. the agent's effective access is live (hostAccess/sshAccess.ts) and its level allows the tool:
 *     ssh needs admin; ssh_probe takes observe or admin, and runs only a probe of the registry
 *     (hostAccess/probes.ts) with its arguments checked, so a probe call that names something else
 *     runs nothing and is not logged;
 *  2. the user's SSH switch is on;
 *  3. the server is one of the user's, by name (an unknown name lists the user's names);
 *  4. the address policy allows its address (vetAddress; serverAddress.ts keeps an internal address
 *     from a user who is not the hub admin);
 *  5. the server is usable (key set: servers.ts usableTarget; the risk box is advice, not a gate) and
 *     its host key is confirmed.
 * Then the command is logged (audit.ts beginCommand) before anything runs, so a command that could
 * not be logged does not run, and the connector's run closes the row: finishCommand, or failCommand
 * when it could not run. What the agent is answered is what the log stored, scrubbed of the secret
 * values the hub holds for the user: the row's own scrub is the authority, the answer's is the
 * same redactor over each stream. While the command runs its output reaches the owner's log row
 * as it arrives, scrubbed on the stream (hostAccess/liveOutput.ts). With `detached` the command is started to outlive the connection
 * and the call answers with a job id (startDetached).
 */

// Between standard output and standard error in the one text a log row holds.
const STDERR_MARKER = '--- stderr ---';

export type ToolName = 'ssh' | 'ssh_probe' | 'ssh_fetch';

export const refuse = (toolName: ToolName, reason: string): HubToolError =>
  new HubToolError(`${toolName} is refused, so it ran nothing: ${reason}`);

// What a failed connect or run is told to the agent as.
export const transportText = (error: TransportError, serverName: string): string => {
  if (error.kind === 'hostKeyChanged') {
    return `server "${serverName}" presented a different host key (${error.fingerprint}) from the one the user confirmed, so the connection was refused. The user must look at the server's host key and confirm it again`;
  }
  if (error.kind === 'timeout') return 'the command did not finish in time and was stopped';
  if (error.kind === 'cancelled') return 'the call was stopped before the command finished';
  if (error.kind === 'blockedAddress') return 'the address is blocked';
  if (error.kind === 'notConfigured') return error.detail;
  if (error.kind === 'refused') return `the server refused the connection: ${error.detail}`;
  if (error.kind === 'unreachable') return `the server could not be reached: ${error.detail}`;
  return 'the server needs a login first';
};

// The server's target, or the refusal that names why it cannot be used.
const usableOrRefuse = async (
  toolName: ToolName,
  userId: number,
  serverId: number,
): Promise<ServerTarget> => {
  try {
    return await usableTarget(userId, serverId);
  } catch (error) {
    if (error instanceof ServersError) throw refuse(toolName, error.message);
    throw error;
  }
};

export const combined = (stdout: string, stderr: string): string =>
  stderr === ''
    ? stdout
    : `${stdout}${stdout.endsWith('\n') || stdout === '' ? '' : '\n'}${STDERR_MARKER}\n${stderr}`;

/*
 * The detached path of the call (card #427), after the same checks as the attached one: the command
 * is logged detachedPending with a job id the hub makes, then started so that it outlives the
 * connection (hostAccess/detachedJob.ts), and the call answers with the job id at once. The result is
 * collected later (sshJobs.ts). The collector is kept from the job until the start has ended
 * (markJobStarting), since the job's folder is not on the server before. An error that leaves the
 * outcome of the start unknown (the time ran out, or the call was stopped, while the launcher ran)
 * leaves the row pending for the collector to settle, finding the job or finding none; any other
 * closes it as failed.
 */
const startDetached = async (
  who: { userId: number; sessionId: string; agentId: number },
  call: {
    server: Server;
    target: ServerTarget;
    command: string;
    seconds: number;
    signal: AbortSignal | undefined;
  },
): Promise<SshAnswer> => {
  const { userId, sessionId, agentId } = who;
  const { server, target, command } = call;
  const jobId = newJobId();
  markJobStarting(jobId);
  try {
    const begun = await beginCommand({
      userId,
      sessionId,
      agentId,
      level: 'admin',
      serverId: server.id,
      grantId: null,
      probe: null,
      command,
      reason: null,
      detached: true,
      jobId,
    });
    if (!begun.ok) {
      throw refuse('ssh', 'the command could not be written to the server command log');
    }
    const commandId = begun.value;
    const ran = await serverConnector().run(
      target,
      { shell: command },
      {
        timeoutMs: call.seconds * 1000,
        maxBytes: SSH_STREAM_MAX_BYTES,
        detachedJobId: jobId,
        signal: call.signal ?? new AbortController().signal,
      },
    );
    const failure = async (text: string): Promise<HubToolError> => {
      const stored = await failCommand(commandId, text);
      return new HubToolError(
        `ssh failed: ${stored.ok ? stored.value.output : text}${stored.ok ? '' : ' (the log row could not be closed)'}`,
      );
    };
    if (!ran.ok) {
      if (ran.error.kind === 'hostKeyChanged') await markHostKeyChanged(userId, server.id);
      const text = transportText(ran.error, server.name);
      if (ran.error.kind === 'timeout' || ran.error.kind === 'cancelled') {
        throw new HubToolError(
          `ssh could not confirm that the detached job started: ${text}. If it did start, its result still reaches you as a hub message (job ${jobId}); if it did not, the server command log shows the job as failed shortly.`,
        );
      }
      throw await failure(text);
    }
    const { exitCode, stdout, stderr, truncated } = ran.value;
    if (exitCode !== 0 || truncated) {
      const why = stderr.trim() === '' ? stdout.trim() : stderr.trim();
      throw await failure(
        `the detached job could not be started (exit code ${truncated ? 'none' : exitCode}): ${why}`,
      );
    }
    return {
      exitCode: null,
      stdout: '',
      stderr: '',
      truncated: false,
      logNote: null,
      detachedJobId: jobId,
    };
  } finally {
    markJobStarted(jobId);
  }
};

/*
 * The user's server by name with everything its use needs checked (steps 3 to 5 above): the refusal
 * names the reason, and an internal address is never shown to a user who may not reach it.
 */
export const resolveServer = async (
  toolName: ToolName,
  userId: number,
  serverName: string,
): Promise<{ server: Server; target: ServerTarget; address: string }> => {
  const server = await Server.findOne({ where: { userId, name: serverName } });
  if (server === null) {
    const names = (await Server.findAll({ where: { userId }, order: [['name', 'ASC']] })).map(
      ({ name }) => `"${name}"`,
    );
    throw refuse(
      toolName,
      names.length === 0
        ? `there is no server named "${serverName}": the user has added no server`
        : `there is no server named "${serverName}". The user's servers are: ${names.join(', ')}`,
    );
  }
  const vetted = await vetServerAddress(userId, server.name, server.host);
  if (!vetted.ok) throw refuse(toolName, vetted.message);
  const target = await usableOrRefuse(toolName, userId, server.id);
  if (target.hostKey === null) {
    throw refuse(
      toolName,
      `the host key of server "${server.name}" is not confirmed (or it changed since it was confirmed). The user confirms it on the server's page`,
    );
  }
  return { server, target, address: vetted.address };
};

// What one call runs: its tool, how it is logged and what is handed to the server.
type Call =
  | { toolName: 'ssh'; command: string; detached: boolean }
  | { toolName: 'ssh_probe'; probeLabel: string; argv: Array<string> };

const serverCommandOf = (call: Call): ServerCommand =>
  call.toolName === 'ssh' ? { shell: call.command } : { argv: call.argv };

/*
 * Steps 1 and 2 above, shared by every tool of the SSH access: the agent's effective access is live
 * and at the level the tool needs (admin for ssh and ssh_fetch), and the user's SSH switch is on.
 */
export const checkSshAccess = async (
  toolName: ToolName,
  userId: number,
  agentId: number,
): Promise<void> => {
  const access = await effectiveAccess(userId, agentId);
  if (access === null) {
    throw refuse(
      toolName,
      "your agent has no live SSH access: none was granted, it was revoked or its time ran out. The user grants it on your agent's Tools tab",
    );
  }
  if (toolName !== 'ssh_probe' && access.level !== 'admin') {
    throw refuse(
      toolName,
      "your agent's SSH access is at the observe level, which runs only the fixed probes of ssh_probe. The user can raise it to admin on your agent's Tools tab, or you can ask for it with ssh_access_request",
    );
  }
  if (!(await sshEnabledFor(userId))) {
    throw refuse(
      toolName,
      'SSH is switched off for your user, so no server can be reached. The user switches it on in Settings › Toolchains › SSH',
    );
  }
};

export const sshOps = (
  caller: HubCaller & { agentId: number },
  limits: HubToolLimits,
): Pick<HubOps, 'ssh' | 'sshProbe'> => {
  const { userId, sessionId, agentId } = caller;

  // Every check in the order above, then the logged run. `call` is already what may run.
  const runCall = async (
    call: Call,
    serverName: string,
    timeoutSeconds: number | undefined,
    signal: AbortSignal | undefined,
  ): Promise<SshAnswer> => {
    const { toolName } = call;
    await checkSshAccess(toolName, userId, agentId);
    const { server, target, address } = await resolveServer(toolName, userId, serverName);

    // a detached run is the free ssh tool's alone, which the admin check above has already let
    // through: no probe call can reach this branch
    if (call.toolName === 'ssh' && call.detached) {
      return startDetached(
        { userId, sessionId, agentId },
        {
          server,
          target: { ...target, address },
          command: call.command,
          seconds: Math.min(
            timeoutSeconds ?? SSH_DEFAULT_TIMEOUT_SECONDS,
            Math.floor(limits.waitMs / 1000),
          ),
          signal,
        },
      );
    }

    const begun = await beginCommand(
      call.toolName === 'ssh'
        ? {
            userId,
            sessionId,
            agentId,
            level: 'admin',
            serverId: server.id,
            // the grant link is not recorded yet: the column stays empty
            grantId: null,
            probe: null,
            command: call.command,
            reason: null,
            detached: false,
          }
        : {
            userId,
            sessionId,
            agentId,
            level: 'observe',
            serverId: server.id,
            grantId: null,
            probe: call.probeLabel,
            command: quoteArgv(call.argv),
            reason: null,
            detached: false,
          },
    );
    if (!begun.ok) {
      throw refuse(toolName, 'the command could not be written to the server command log');
    }
    const commandId = begun.value;

    const maxSeconds = Math.floor(limits.waitMs / 1000);
    const seconds = Math.min(timeoutSeconds ?? SSH_DEFAULT_TIMEOUT_SECONDS, maxSeconds);
    // the owner watches the output arrive in the log row, scrubbed on the stream (liveOutput.ts); it
    // is dropped once the row is closed, which replaces it
    const live = startLiveOutput(userId, commandId, await loadRedactor(userId));
    try {
      const ran = await serverConnector().run({ ...target, address }, serverCommandOf(call), {
        timeoutMs: seconds * 1000,
        maxBytes: SSH_STREAM_MAX_BYTES,
        signal: signal ?? new AbortController().signal,
        onOutput: live.push,
      });

      if (!ran.ok) {
        if (ran.error.kind === 'hostKeyChanged') await markHostKeyChanged(userId, server.id);
        const text = transportText(ran.error, server.name);
        const stored = await failCommand(commandId, text);
        throw new HubToolError(
          `${toolName} failed: ${stored.ok ? stored.value.output : text}${stored.ok ? '' : ' (the log row could not be closed)'}`,
        );
      }

      const { exitCode, stdout, stderr, truncated } = ran.value;
      const redactor = await loadRedactor(userId);
      // a cut stream may end in the first part of a secret: scrub it as one that is still growing
      const scrub = truncated ? redactor.settled : redactor.text;
      const shownStdout = scrub(stdout);
      const shownStderr = scrub(stderr);
      const logged = await finishCommand(commandId, {
        // a command the hub ended has no exit code of its own (transport.ts)
        exitCode: truncated ? null : exitCode,
        output: combined(shownStdout, shownStderr),
        truncated,
      });
      return {
        exitCode: truncated ? null : exitCode,
        stdout: shownStdout,
        stderr: shownStderr,
        truncated,
        logNote: logged.ok ? null : 'Note: the server command log row could not be closed.',
        detachedJobId: null,
      };
    } finally {
      live.end();
    }
  };

  return {
    ssh: async ({ server, command, timeoutSeconds, detached, signal }) =>
      runCall(
        { toolName: 'ssh', command, detached: detached === true },
        server,
        timeoutSeconds,
        signal,
      ),

    sshProbe: async ({ server, probe, args, timeoutSeconds, signal }) => {
      const planned = planProbe(probe, args);
      if (!planned.ok) throw refuse('ssh_probe', planned.error.message);
      const { label, argv } = planned.value;
      return runCall(
        { toolName: 'ssh_probe', probeLabel: label, argv },
        server,
        timeoutSeconds,
        signal,
      );
    },
  };
};
