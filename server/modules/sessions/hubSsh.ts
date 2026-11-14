import Server from '../../database/models/Server';
import { SSH_DEFAULT_TIMEOUT_SECONDS, SSH_STREAM_MAX_BYTES } from '../hostAccess/sshLimits';
import { beginCommand, failCommand } from '../hostAccess/audit';
import { closeWithOutput, connectableServer, transportText } from '../hostAccess/commandOutcome';
import { markJobStarted, markJobStarting, newJobId } from '../hostAccess/detachedJob';
import { serverConnector } from '../hostAccess/serverConnector';
import { markHostKeyChanged } from '../hostAccess/serverHostKey';
import { effectiveAccess } from '../hostAccess/sshAccess';
import { sshEnabledFor } from '../hostAccess/sshSwitch';
import type { ServerTarget } from '../hostAccess/transport';
import { HubToolError } from '../claude/tools/contract';
import type { HubCaller, HubOps, SshAnswer } from '../claude/tools/contract';
import type { HubToolLimits } from '../claude/tools/settings';

/*
 * The hub operation behind the ssh tool (claude/tools/ssh.ts), bound to the calling session, its
 * user and its agent. Nothing about which user, agent or session is the model's to name, and every
 * call checks everything again, so a revoke, a time that ran out or the switch turned off stops the
 * next call at once. In this order, each refusal naming its reason and running nothing:
 *  1. the agent's effective access is live (hostAccess/sshAccess.ts);
 *  2. the user's SSH switch is on;
 *  3. the server is one of the user's, by name (an unknown name lists the user's names);
 *  4. the address policy allows its address (serverAddress.ts keeps an internal address from a user
 *     who is not the hub admin);
 *  5. the server is usable (key set: servers.ts usableTarget; the risk box is advice, not a gate) and
 *     its host key is confirmed (4 and 5: hostAccess/commandOutcome.ts connectableServer).
 * Then the command is logged (audit.ts beginCommand) before anything runs, so a command that could
 * not be logged does not run, and the connector's run closes the row: finishCommand, or failCommand
 * when it could not run. What the agent is answered is what the log stored, scrubbed of the secret
 * values the hub holds for the owner: the row's own scrub is the authority, the answer's is the
 * same redactor over each stream.
 *
 * With `detached` the command is started so that it outlives the connection, and the call answers
 * with its job id at once. Its row is written detachedPending, and the hub collects the result
 * later (sessions/sshJobs.ts), when the agent's access may have ended. The only error that leaves
 * such a row pending is one where the hub cannot tell whether the job started (the call's time ran
 * out, or it was stopped, while the launcher ran): the collector settles the row, finding the job
 * or finding none.
 */

const refuse = (reason: string): HubToolError =>
  new HubToolError(`ssh is refused, so it ran nothing: ${reason}`);

// Nothing the agent is shown of a command that has not ended.
const STARTED_ANSWER = {
  exitCode: null,
  stdout: '',
  stderr: '',
  truncated: false,
  logNote: null,
} as const;

export const sshOps = (
  caller: HubCaller & { agentId: number },
  limits: HubToolLimits,
): Pick<HubOps, 'ssh'> => {
  const { userId, sessionId, agentId } = caller;

  // Logs the command and runs it on the target, attached or, with a job id, detached.
  const runAndLog = async (
    call: { command: string; seconds: number; signal: AbortSignal | undefined },
    server: Server,
    target: ServerTarget,
    jobId: string | null,
  ): Promise<SshAnswer> => {
    const begun = await beginCommand({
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
      detached: jobId !== null,
      jobId,
    });
    if (!begun.ok) {
      throw refuse('the command could not be written to the server command log');
    }
    const commandId = begun.value;

    const ran = await serverConnector().run(
      target,
      { shell: call.command },
      {
        timeoutMs: call.seconds * 1000,
        maxBytes: SSH_STREAM_MAX_BYTES,
        ...(jobId === null ? {} : { detachedJobId: jobId }),
        signal: call.signal ?? new AbortController().signal,
      },
    );

    if (!ran.ok) {
      if (ran.error.kind === 'hostKeyChanged') await markHostKeyChanged(userId, server.id);
      const text = transportText(ran.error, server.name);
      if (jobId !== null && (ran.error.kind === 'timeout' || ran.error.kind === 'cancelled')) {
        throw new HubToolError(
          `ssh could not confirm that the detached job started: ${text}. If it did start, its result still reaches you as a hub message (job ${jobId}); if it did not, the server command log shows the job as failed shortly.`,
        );
      }
      const stored = await failCommand(commandId, text);
      throw new HubToolError(
        `ssh failed: ${stored.ok ? stored.value.output : text}${stored.ok ? '' : ' (the log row could not be closed)'}`,
      );
    }

    if (jobId !== null) {
      const { exitCode, stdout, stderr, truncated } = ran.value;
      if (exitCode !== 0 || truncated) {
        const reason = `the detached job could not be started (exit code ${truncated ? 'none' : exitCode}): ${stderr.trim() === '' ? stdout.trim() : stderr.trim()}`;
        const stored = await failCommand(commandId, reason);
        throw new HubToolError(
          `ssh failed: ${stored.ok ? stored.value.output : reason}${stored.ok ? '' : ' (the log row could not be closed)'}`,
        );
      }
      return { ...STARTED_ANSWER, detachedJobId: jobId };
    }

    const closed = await closeWithOutput(userId, commandId, ran.value);
    return {
      exitCode: closed.exitCode,
      stdout: closed.stdout,
      stderr: closed.stderr,
      truncated: closed.truncated,
      logNote: closed.rowOpen ? 'Note: the server command log row could not be closed.' : null,
      detachedJobId: null,
    };
  };

  return {
    ssh: async ({ server: serverName, command, timeoutSeconds, detached, signal }) => {
      const access = await effectiveAccess(userId, agentId);
      if (access === null) {
        throw refuse(
          "your agent has no live SSH access: none was granted, it was revoked or its time ran out. The user grants it on your agent's Tools tab",
        );
      }
      if (!(await sshEnabledFor(userId))) {
        throw refuse(
          'SSH is switched off for your user, so no server can be reached. The user switches it on in Settings › Toolchains › SSH',
        );
      }
      const server = await Server.findOne({ where: { userId, name: serverName } });
      if (server === null) {
        const names = (await Server.findAll({ where: { userId }, order: [['name', 'ASC']] })).map(
          ({ name }) => `"${name}"`,
        );
        throw refuse(
          names.length === 0
            ? `there is no server named "${serverName}": the user has added no server`
            : `there is no server named "${serverName}". The user's servers are: ${names.join(', ')}`,
        );
      }
      const connectable = await connectableServer(userId, server);
      if (!connectable.ok) throw refuse(connectable.message);

      const maxSeconds = Math.floor(limits.waitMs / 1000);
      const seconds = Math.min(timeoutSeconds ?? SSH_DEFAULT_TIMEOUT_SECONDS, maxSeconds);
      const call = { command, seconds, signal };
      if (detached !== true) return runAndLog(call, server, connectable.target, null);
      const jobId = newJobId();
      // the collector must not look for the job's folder before the launcher has made it
      markJobStarting(jobId);
      try {
        return await runAndLog(call, server, connectable.target, jobId);
      } finally {
        markJobStarted(jobId);
      }
    },
  };
};
