import type { SshAccessLevel } from '../../../../shared/validation/SshAccess';

/*
 * The ops behind the ssh, ssh_probe and ssh_access_request tools, part of HubOps (contract.ts).
 */

/*
 * What the ssh and ssh_probe tools' operations answer (sessions/hubSsh.ts): the command's streams as scrubbed of the
 * user's secret values, its exit code (null when the hub ended it because an output passed its
 * cap), and whether either stream was cut. logNote says when the log row could not be closed.
 */
export interface SshAnswer {
  exitCode: number | null;
  stdout: string;
  stderr: string;
  truncated: boolean;
  logNote: string | null;
}

// What the ssh_access_request op answers (sessions/sshAccessRequests.ts): the text the agent reads;
// `decided` when the decision came back in this call, `submitted` when it did not (the Inbox's).
export interface SshRequestAnswer {
  changeId: number;
  state: 'decided' | 'submitted';
  text: string;
}

export interface SshOps {
  // the ssh tool: one command on one of the user's servers, refused unless the agent's SSH access is
  // live (sessions/hubSsh.ts); `signal` is the call's abort
  ssh: (input: {
    server: string;
    command: string;
    timeoutSeconds?: number | undefined;
    signal: AbortSignal | undefined;
  }) => Promise<SshAnswer>;
  // the ssh_probe tool: one probe of the registry (hostAccess/probes.ts) on one of the user's
  // servers, refused unless the agent's SSH access is live at either level (sessions/hubSsh.ts)
  sshProbe: (input: {
    server: string;
    probe: string;
    args?: Record<string, string | number> | undefined;
    timeoutSeconds?: number | undefined;
    signal: AbortSignal | undefined;
  }) => Promise<SshAnswer>;
  // the ssh_access_request tool: asks the owner for SSH access for the agent's own sake
  // (sessions/sshAccessRequests.ts); `signal` is the call's abort
  sshAccessRequest: (input: {
    hours: number | null;
    // left out: admin
    level?: SshAccessLevel | undefined;
    reason: string;
    signal: AbortSignal | undefined;
  }) => Promise<SshRequestAnswer>;
}
