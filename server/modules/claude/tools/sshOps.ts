import type { SshAccessLevel, SshUntil } from '../../../../shared/validation/SshAccess';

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
  detachedJobId: string | null; // a detached run's job id: answered before it ends, the rest empty
}

// What the ssh_access_request op answers (sessions/sshAccessRequests.ts): the text the agent reads;
// `decided` when the decision came back in this call, `submitted` when it did not (the Inbox's).
export interface SshRequestAnswer {
  changeId: number;
  state: 'decided' | 'submitted';
  text: string;
}

// What the ssh_fetch tool's operation answers: where the copy is, as the agent names the path, and
// its size. logNote says when the log row could not be closed.
export interface SshFetchAnswer {
  path: string;
  bytes: number;
  logNote: string | null;
}

export interface SshOps {
  // the ssh tool: one command on one of the user's servers, refused unless the agent's SSH access is
  // live (sessions/hubSsh.ts); `signal` is the call's abort
  ssh: (input: {
    server: string;
    command: string;
    timeoutSeconds?: number | undefined;
    // admin level only (the ssh tool alone has it): start the command so it outlives the call
    detached?: boolean | undefined;
    signal: AbortSignal | undefined;
  }) => Promise<SshAnswer>;
  // the ssh_fetch tool: one file of one of the user's servers copied into the agent's sandbox /tmp,
  // refused unless the agent's SSH access is live at the admin level (sessions/hubSshFetch.ts)
  sshFetch: (input: {
    server: string;
    path: string;
    timeoutSeconds?: number | undefined;
    signal: AbortSignal | undefined;
  }) => Promise<SshFetchAnswer>;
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
    // give exactly one of until and hours (hours is the older way to say hours or no limit)
    until?: SshUntil | undefined;
    hours?: number | null | undefined;
    // left out: admin
    level?: SshAccessLevel | undefined;
    reason: string;
    signal: AbortSignal | undefined;
  }) => Promise<SshRequestAnswer>;
}
